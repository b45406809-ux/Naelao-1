import { PRODUCT_END_USER_PATH_PATTERNS } from "../../../workers/router/src/index.js";
import { read, sourceFiles } from "./repo";
import { routerRoutes } from "./router-routes";

/** The shell API wrappers live in apps/shell/src/lib/api.ts (barrel) and apps/shell/src/lib/api/*.ts (D22.W7 split). */
function isShellApiWrapperFile(file: string): boolean {
  return file === "apps/shell/src/lib/api.ts" || file.startsWith("apps/shell/src/lib/api/");
}

/**
 * D-028 triage aid (static analysis only, no network). For every literal shell `/v1` path that is not on the product
 * end-user allowlist it records:
 *   router_route_exists      some route registered on the real router app matches the path (any method)
 *   router_match             the first matching route (`concrete` = not served by a trailing-wildcard proxy)
 *   principal_required       what the code says the caller must be:
 *       "end_user_member"    spaces `requireSpaceMembership` floor is viewer/member for some method: the route was DESIGNED
 *                            for product end users (router allowlist gap => likely bug)
 *       "end_user_admin"     floor is admin/owner for every listed method: only a Space-admin end user or a builder
 *       "owner_jwt"          router handler itself restricts to owner/admin (or team API key)
 *       "owner_jwt_default"  no end-user floor registered downstream and no explicit gate: reachable with a platform JWT
 *                            (the router rejects nps_ tokens on it); builder/owner surface by construction
 *       "unknown"            no downstream route or gate could be found
 *   shell_caller_file        every `file:line` where the shell spells the path, plus the enclosing exported function
 *   triage                   "likely_bug" | "likely_owner_only" | "unknown" (heuristic summary of the above)
 */
export interface D028Entry {
  router_route_exists: boolean;
  router_match: { method: string; path: string; concrete: boolean } | null;
  principal_required:
    | "end_user_member"
    | "end_user_admin"
    | "owner_jwt"
    | "owner_jwt_default"
    | "unknown";
  downstream: { worker: string; floors: Record<string, string> } | null;
  shell_caller_file: string[];
  shell_functions: string[];
  triage: "likely_bug" | "likely_owner_only" | "unknown";
  basis: string;
}

function toRegExp(honoPath: string): RegExp {
  const source = honoPath
    .split("/")
    .map((s) =>
      s === "*"
        ? ".*"
        : s.startsWith(":")
          ? "[^/]+"
          : s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")
    )
    .join("/");
  return new RegExp(`^${source}$`);
}

/** Normalize whole-segment ids; retain glued dynamic suffixes as `*` rather than losing them. */
export function normalizeLiteral(raw: string): string {
  // Strip the query delimiter outside `${...}` expressions, so a conditional expression in a
  // template literal does not truncate the pathname at its own `?` token.
  let queryAt = -1;
  let interpolationDepth = 0;
  for (let i = 0; i < raw.length; i++) {
    if (interpolationDepth === 0 && raw[i] === "?") {
      queryAt = i;
      break;
    }
    if (raw[i] === "$" && raw[i + 1] === "{") {
      interpolationDepth++;
      i++;
      continue;
    }
    if (interpolationDepth > 0 && raw[i] === "{") interpolationDepth++;
    else if (interpolationDepth > 0 && raw[i] === "}") interpolationDepth--;
  }
  const noQuery = queryAt >= 0 ? raw.slice(0, queryAt) : raw;
  const segments = noQuery.split("/").map((segment) => {
    const expressions = [...segment.matchAll(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g)];
    if (expressions.length === 1 && expressions[0]?.[0] === segment)
      return ":p";
    // A glued or path-valued interpolation cannot safely be reduced to the literal prefix. Keep
    // a catch-all segment so this remains an explicit unknown instead of a false `/apps/` route.
    if (expressions.length > 0) return "*";
    return segment;
  });
  return segments.join("/");
}

/** Recover complete endpoint patterns from the two Shell wrappers that build paths dynamically. */
function dynamicWrapperPaths(
  file: string,
  fn: string,
  src: string
): string[] | null {
  if (!isShellApiWrapperFile(file)) return null;
  // These Shell operations interpolate a finite action union into the last path segment. Expand
  // the declared values so exact router allowlist alternatives are recognized as product-user
  // routes instead of being reported as a generic `:p` allowlist gap.
  if (fn === "actOnBotOwnershipTransfer")
    return ["accept", "decline", "cancel"].map(
      (action) => `/v1/spaces/:p/bot-ownership-transfers/:p/${action}`
    );
  if (fn === "decideLearning")
    return ["approve", "reject"].map(
      (action) => `/v1/spaces/:p/projects/:p/learnings/:p/${action}`
    );
  if (fn === "actOnGroupBoardTask")
    return ["claim", "submit", "review", "vote"].map(
      (action) => `/v1/spaces/:p/groups/:p/board/:p/${action}`
    );

  const start = src.lastIndexOf(`export function ${fn}(`);
  const localStart = start >= 0 ? start : src.lastIndexOf(`function ${fn}(`);
  if (localStart < 0) return null;
  const nextExport = src.indexOf("\nexport ", localStart + 1);
  const body = src.slice(localStart, nextExport < 0 ? src.length : nextExport);

  // This internal builder is called by the exported get/save helpers immediately below it. Its
  // nested template literal in the optional query previously confused the path-string scanner.
  if (fn === "assistantVoicePath") return ["/v1/spaces/:p/assistant-voice"];

  if (fn === "callSpaceSharedExtensionApi") {
    // The dynamic suffix is a finite union in request.path. Expand every declared endpoint rather
    // than treating the whole API as the `/apps/` prefix or guessing one route.
    const annotation = /path:\s*((?:"[^\"]+"\s*(?:\|\s*"[^\"]+"\s*)*)+);/.exec(
      body
    )?.[1];
    if (!annotation) return null;
    const suffixes = [...annotation.matchAll(/"([^\"]+)"/g)].map(
      (m) => m[1] as string
    );
    return suffixes.map((suffix) => `/v1/spaces/:p/apps/:p${suffix}`);
  }

  if (fn === "callProjectExtensionStorageUsage") {
    // This wrapper assembles the URL from static quoted pieces and encoded identifiers. Preserve
    // the complete route shape; discard its installation_id query because routing ignores it.
    const expression = /const path\s*=\s*([\s\S]*?);\s*return apiFetch/.exec(
      body
    )?.[1];
    if (!expression) return null;
    const full = expression
      .split(/\s*\+\s*/)
      .map((piece) => {
        const literal = /^"(?:[^"\\]|\\.)*"$/.test(piece.trim())
          ? (JSON.parse(piece.trim()) as string)
          : ":p";
        return literal;
      })
      .join("");
    return [normalizeLiteral(full)];
  }

  return null;
}

interface Floor {
  worker: string;
  pattern: string;
  floors: Record<string, string>;
}

function collectFloors(): Floor[] {
  const out: Floor[] = [];
  for (const worker of ["spaces", "agents"]) {
    for (const file of sourceFiles(`workers/${worker}/src`)) {
      const src = read(file);
      if (!src.includes("requireSpaceMembership(")) continue;
      const consts = new Map(
        [...src.matchAll(/const\s+(\w+)\s*=\s*(["'`])([^"'`]+)\2\s*;/g)].map(
          (m) => [m[1] as string, m[3] as string]
        )
      );
      const resolve = (token: string, at: number): string[] => {
        const t = token.trim();
        if (/^["'`]/.test(t)) return [t.slice(1, -1)];
        if (consts.has(t)) return [consts.get(t) as string];
        // `for (const path of [A, B]) { app.use(path, ...` -> the array literal just before
        const loop = new RegExp(
          `for\\s*\\(const\\s+${t}\\s+of\\s+\\[([^\\]]*)\\]\\)`
        ).exec(src.slice(Math.max(0, at - 600), at));
        return loop
          ? (loop[1] as string)
              .split(",")
              .map((x) => x.trim())
              .flatMap((x) =>
                /^["'`]/.test(x)
                  ? [x.slice(1, -1)]
                  : consts.has(x)
                    ? [consts.get(x) as string]
                    : []
              )
          : [];
      };
      for (const m of src.matchAll(
        /\.use\(\s*([^,]+?)\s*,\s*requireSpaceMembership\(\{([^}]*)\}\)\)/g
      )) {
        const floors = Object.fromEntries(
          [
            ...(m[2] as string).matchAll(
              /([A-Z]+)\s*:\s*"(viewer|member|admin|owner)"/g
            ),
          ].map((f) => [f[1] as string, f[2] as string])
        );
        for (const pattern of resolve(m[1] as string, m.index as number))
          out.push({ worker, pattern, floors });
      }
    }
  }
  return out;
}

/** Explicit owner/admin or team-key gates written inside router handlers: path regexes. */
const ROUTER_OWNER_GATES: Array<{ re: RegExp; basis: string }> = [
  {
    re: /^\/v1\/(domains|subdomains)(\/|$)/,
    basis:
      "router handler 403s unless claims.role is owner/admin (portal domain mappings)",
  },
  {
    re: /^\/v1\/builder(\/|$)/,
    basis: "team administration surface (builder JWT or nbk_ team API key)",
  },
];

export function buildD028Triage(): {
  _meta: Record<string, unknown>;
  paths: Record<string, D028Entry>;
} {
  const endUserAllowed = (path: string) => {
    const stripped = path.replace(/^\/v1(?=\/|$)/, "") || "/";
    return PRODUCT_END_USER_PATH_PATTERNS.some((p) => p.test(stripped));
  };
  const preAuth = [
    /^\/v1\/spaces\/[^/]+\/end-users\//,
    /^\/v1\/products\/by-slug\//,
    /^\/v1\/auth\//,
  ];
  const routes = routerRoutes();
  const floors = collectFloors();
  const shellFiles = sourceFiles("apps/shell/src");

  // A helper exported from api.ts is not proof of a product-user UI flow. Count it as reachable
  // only when another Shell module actually references that exported function; this prevents
  // abandoned tunnel wrappers from being treated as allowlist bugs.
  const hasExternalShellCaller = (fn: string): boolean => {
    const escaped = fn.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const ref = new RegExp(`\\b${escaped}\\b`);
    return shellFiles.some(
      (candidate) =>
        !isShellApiWrapperFile(candidate) && ref.test(read(candidate))
    );
  };

  const entries = new Map<string, D028Entry>();
  for (const file of sourceFiles("apps/shell/src")) {
    const src = read(file);
    for (const m of src.matchAll(/([`'"])(\/v1\/[^`'"\n]*)\1/g)) {
      const literal = m[2] as string;
      const line = src.slice(0, m.index).split("\n").length;
      const before = src.slice(0, m.index as number);
      const fn =
        [
          ...before.matchAll(/(?:export\s+)?(?:async\s+)?function\s+(\w+)/g),
        ].pop()?.[1] ??
        [...before.matchAll(/export\s+const\s+(\w+)\s*=/g)].pop()?.[1] ??
        "(module)";
      // A top-level URL base is a path-building constant, not an HTTP request call site.
      if (fn === "(module)") continue;
      const normalizedPaths = dynamicWrapperPaths(file, fn, src) ?? [
        normalizeLiteral(literal),
      ];
      for (const normalized of normalizedPaths) {
        const concrete = normalized.replace(/:p/g, "x");
        if (preAuth.some((p) => p.test(concrete)) || endUserAllowed(concrete))
          continue;
        const existing = entries.get(normalized);
        if (existing) {
          existing.shell_caller_file.push(`${file}:${line}`);
          if (!existing.shell_functions.includes(fn))
            existing.shell_functions.push(fn);
          continue;
        }

        const match = routes.find((r) => toRegExp(r.path).test(concrete));
        const spacesPath = concrete.replace(/^\/v1/, "");
        const floor = floors.filter((f) =>
          toRegExp(f.pattern).test(spacesPath)
        );
        const merged: Record<string, string> = {};
        for (const f of floor) Object.assign(merged, f.floors);
        const ranks = Object.values(merged);
        const gate = ROUTER_OWNER_GATES.find((g) => g.re.test(concrete));
        const uncalledApiWrapper =
          isShellApiWrapperFile(file) && !hasExternalShellCaller(fn);

        let principal: D028Entry["principal_required"];
        let basis: string;
        if (uncalledApiWrapper) {
          principal = "unknown";
          basis = `exported API wrapper ${fn} has no caller elsewhere under apps/shell/src; there is no verified end-user UI flow`;
        } else if (!match) {
          principal = "unknown";
          basis = "no router route matches";
        } else if (normalized.includes("*")) {
          principal = "unknown";
          basis =
            "the path contains a genuinely dynamic suffix that cannot be resolved from the source literal";
        } else if (gate) {
          principal = "owner_jwt";
          basis = gate.basis;
        } else if (ranks.some((r) => r === "viewer" || r === "member")) {
          principal = "end_user_member";
          basis = `${floor[0]?.worker} requireSpaceMembership floors ${JSON.stringify(merged)} on ${floor.map((f) => f.pattern).join(", ")}: designed for end-user members, but the router allowlist rejects nps_ tokens here`;
        } else if (ranks.length) {
          principal = "end_user_admin";
          basis = `${floor[0]?.worker} requireSpaceMembership floors ${JSON.stringify(merged)}: admin/owner only (a Space-admin end user would still be blocked by the router allowlist)`;
        } else {
          principal = "owner_jwt_default";
          basis =
            "no requireSpaceMembership floor downstream and no explicit router gate: only a platform JWT passes the router, so builder/owner surface by construction";
        }
        const triage: D028Entry["triage"] =
          principal === "end_user_member"
            ? "likely_bug"
            : principal === "unknown"
              ? "unknown"
              : "likely_owner_only";
        entries.set(normalized, {
          router_route_exists: Boolean(match),
          router_match: match
            ? {
                method: match.method,
                path: match.path,
                concrete: !match.path.endsWith("*"),
              }
            : null,
          principal_required: principal,
          downstream: floor.length
            ? { worker: floor[0]?.worker as string, floors: merged }
            : null,
          shell_caller_file: [`${file}:${line}`],
          shell_functions: [fn],
          triage,
          basis,
        });
      }
    }
  }
  const paths = Object.fromEntries(
    [...entries.entries()].sort(([a], [b]) => a.localeCompare(b))
  );
  const counts = (key: keyof D028Entry) =>
    Object.values(paths).reduce<Record<string, number>>((acc, e) => {
      const v = String(e[key]);
      acc[v] = (acc[v] ?? 0) + 1;
      return acc;
    }, {});
  return {
    _meta: {
      defect: "D-028",
      generated_by:
        "tests/contract/helpers/d028-triage.ts (static analysis; regenerate with UPDATE_D028=1)",
      note: "Heuristic. `likely_bug` = downstream spaces/agents declares an end-user member floor but the router allowlist (PRODUCT_END_USER_PATH_PATTERNS) does not list the path. `likely_owner_only` = admin/owner floor, explicit router gate, or no end-user floor at all. Verify against the shell UI that calls it before changing the allowlist.",
      unique_paths: Object.keys(paths).length,
      // One dynamic wrapper can expand to several concrete endpoint patterns. Count its original
      // source line once, so this remains a call-site count rather than a path-variant count.
      call_sites: new Set(
        Object.values(paths).flatMap((e) => e.shell_caller_file)
      ).size,
      by_triage: counts("triage"),
      by_principal: counts("principal_required"),
    },
    paths,
  };
}
