// MS-51: template-declared Project runtime. Local/mock evidence: the real Hono routes with a mocked SpaceDO and Agents worker.
import { describe, expect, it } from "vitest";
import { mintInternalToken } from "@naelao/http";
import { certifyStateDeltaArtifact } from "@naelao/security";
import type { SpaceBlueprint } from "@naelao/agent-sdk";
import worker from "./index.js";
import { attachBlueprintRuntimeProfiles, evaluateTemplateRuntimeProfiles, normalizeBlueprintRuntimeProfiles, loadApprovedImageProfiles, type ApprovedImageProfile } from "./template-runtime-profile.js";

const SECRET = "template-runtime-secret";
const TENANT = "tenant-rt";
const APPROVED: ApprovedImageProfile[] = [
  { id: "base", capabilities: ["media.audio_extract"], minimumProfile: "lite" },
  { id: "video-editing", capabilities: ["media.audio_extract", "media.frame_extract", "extension.native_execute"], minimumProfile: "standard-2" },
];
const blueprint = (runtime?: Record<string, unknown>): SpaceBlueprint => ({ id: "tpl_video", schemaVersion: "2.0", metadata: { name: "Video editing" }, templateCategory: "other",
  projects: [{ id: "edit", name: "Edit", kind: "DualPane", templateMode: "cowork_studio", viewports: {}, systemPrompt: "Edit", initialTasks: [], starterFiles: [],
    ...(runtime ? { runtime: runtime as never } : {}) }], requiredExtensions: [], requiredCredentials: [] });

describe("template runtime profile helpers", () => {
  it("attaches by Project id and refuses unknown Projects and builder-supplied installs", () => {
    expect(attachBlueprintRuntimeProfiles(blueprint(), { edit: { imageProfile: "video-editing" } }).projects[0]!.runtime).toEqual({ imageProfile: "video-editing" });
    expect(() => attachBlueprintRuntimeProfiles(blueprint(), { nope: { imageProfile: "base" } })).toThrow("blueprint_runtime_profile_project_unknown");
    expect(() => attachBlueprintRuntimeProfiles(blueprint(), { edit: { imageProfile: "base", packages: ["ffmpeg"] } })).toThrow("blueprint_runtime_install_unsupported");
    expect(() => attachBlueprintRuntimeProfiles(blueprint(), { edit: { imageProfile: "base", setup: "apt-get install x" } })).toThrow("blueprint_runtime_install_unsupported");
    expect(() => attachBlueprintRuntimeProfiles(blueprint(), [])).toThrow("blueprint_runtime_profile_invalid");
  });
  it("publish gate: only an approved image profile; fills in the image minimum size; refuses a smaller size", () => {
    expect(normalizeBlueprintRuntimeProfiles(blueprint({ imageProfile: "video-editing" }), APPROVED).projects[0]!.runtime).toEqual({ imageProfile: "video-editing", sizeProfile: "standard-2" });
    expect(normalizeBlueprintRuntimeProfiles(blueprint({ imageProfile: "video-editing", sizeProfile: "standard-4" }), APPROVED).projects[0]!.runtime!.sizeProfile).toBe("standard-4");
    expect(() => normalizeBlueprintRuntimeProfiles(blueprint({ imageProfile: "arbitrary-image" }), APPROVED)).toThrow("template_runtime_image_not_approved");
    expect(() => normalizeBlueprintRuntimeProfiles(blueprint({ imageProfile: "video-editing", sizeProfile: "standard-1" }), APPROVED)).toThrow("template_runtime_size_below_image_minimum");
    expect(() => normalizeBlueprintRuntimeProfiles(blueprint({ imageProfile: "video-editing" }), [])).toThrow("template_runtime_image_not_approved");
  });
  it("admission: plan floor from the size, a clear reason, and required versus optional behavior", () => {
    const ok = evaluateTemplateRuntimeProfiles(blueprint({ imageProfile: "video-editing", sizeProfile: "standard-2" }), "growth", APPROVED)[0]!;
    expect(ok).toMatchObject({ status: "selected", reason: null, size_profile: "standard-2", minimum_plan: "growth" });
    expect(ok.credits_per_hour).toBeGreaterThan(0);
    const blocked = evaluateTemplateRuntimeProfiles(blueprint({ imageProfile: "video-editing", sizeProfile: "standard-3" }), "growth", APPROVED)[0]!;
    expect(blocked).toMatchObject({ status: "blocked", reason: "plan_required", minimum_plan: "business" });
    expect(evaluateTemplateRuntimeProfiles(blueprint({ imageProfile: "video-editing", sizeProfile: "standard-3", required: false }), "free", APPROVED)[0]).toMatchObject({ status: "downgraded", reason: "plan_required" });
    expect(evaluateTemplateRuntimeProfiles(blueprint({ imageProfile: "gone" }), "enterprise", APPROVED)[0]).toMatchObject({ status: "blocked", reason: "image_profile_unavailable", size_profile: null });
    expect(evaluateTemplateRuntimeProfiles(blueprint({ imageProfile: "video-editing", sizeProfile: "lite" }), "enterprise", APPROVED)[0]).toMatchObject({ status: "blocked", reason: "size_below_image_minimum" });
    expect(evaluateTemplateRuntimeProfiles(blueprint(), "free", APPROVED)).toEqual([]);
  });
  it("loadApprovedImageProfiles fails closed when Agents is missing, errors or returns a malformed list", async () => {
    const env = (fetcher?: (request: Request) => Promise<Response>) => ({ PLATFORM_SECRET: SECRET, ...(fetcher ? { AGENTS_WORKER: { fetch: fetcher } as never } : {}) });
    expect(await loadApprovedImageProfiles(env())).toBeNull();
    expect(await loadApprovedImageProfiles(env(async () => new Response("x", { status: 503 })))).toBeNull();
    expect(await loadApprovedImageProfiles(env(async () => Response.json({ images: [] })))).toBeNull();
    expect(await loadApprovedImageProfiles(env(async () => Response.json({ project_runtime_profiles: [{ id: "base", capabilities: [], minimum_profile: "huge" }] })))).toBeNull();
    expect(await loadApprovedImageProfiles(env(async () => Response.json({ project_runtime_profiles: [{ id: "base", capabilities: ["document.pdf_render"], minimum_profile: "lite" }] }))))
      .toEqual([{ id: "base", capabilities: ["document.pdf_render"], minimumProfile: "lite" }]);
  });
});

async function harness(options: { flag?: boolean; plan?: string; runtime?: Record<string, unknown>; approved?: unknown; putStatus?: number } = {}) {
  const { flag = true, plan = "growth", runtime = { imageProfile: "video-editing", sizeProfile: "standard-2" } } = options;
  const artifact = blueprint(runtime);
  const certificate = await certifyStateDeltaArtifact(artifact, { fixtures: Array.from({ length: 50 }, (_, i) => ({ id: `r-${i}` })) },
    { runner: "naelao-state-delta-v1", passed: 50, total: 50, securityViolations: 0, tokensUsed: 0, maximumCostUpperBoundUsd: 0.025, diagnostics: [] }, SECRET, TENANT);
  if (!certificate) throw new Error("test_certificate_not_issued");
  const instantiations: unknown[] = [];
  const stub = { fetch: async (request: Request) => {
    const url = new URL(request.url);
    if (url.pathname === "/extension-installations") return Response.json({ installations: [] });
    if (url.pathname === "/blueprints/instantiate") { instantiations.push(await request.json()); return Response.json({ projectIds: ["proj-new"] }, { status: 201 }); }
    return new Response("not found", { status: 404 });
  } };
  const agentCalls: Array<{ method: string; path: string; body?: Record<string, unknown>; headers: Headers }> = [];
  const AGENTS_WORKER = { fetch: async (request: Request) => {
    const url = new URL(request.url);
    agentCalls.push({ method: request.method, path: url.pathname, headers: request.headers, ...(request.method === "PUT" ? { body: await request.json() as Record<string, unknown> } : {}) });
    if (url.pathname === "/container-images") return Response.json({ images: [], project_runtime_profiles: options.approved ?? [
      { id: "base", capabilities: ["media.audio_extract"], minimum_profile: "lite" },
      { id: "video-editing", capabilities: ["media.audio_extract", "extension.native_execute"], minimum_profile: "standard-2" }] });
    if (request.method === "PUT" && url.pathname.endsWith("/main-runtime-profile")) return Response.json({ profile: "standard-2", imageProfileId: "video-editing", version: 1, changed: true }, { status: options.putStatus ?? 200 });
    return new Response("nope", { status: 404 });
  } };
  const db = { prepare: (sql: string) => ({ bind: (..._args: unknown[]) => ({
    first: async () => /FROM spaces/.test(sql) ? { id: "space-rt", config_json: "{}" } : /FROM orgs/.test(sql) ? { plan_tier: plan } : null,
    all: async () => ({ results: [] }), run: async () => ({ success: true }),
  }) }) };
  const env = { PLATFORM_SECRET: SECRET, PLATFORM_DB: db, AGENTS_WORKER, ...(flag ? { TEMPLATE_RUNTIME_PROFILE_ENABLED: "true" } : {}),
    SCRIPTS_R2: { get: async (key: string) => key === `blueprints/${TENANT}/${artifact.id}.json` ? { json: async () => ({ blueprint: artifact, conformanceCertificate: certificate }) } : null },
    SPACE_DO: { idFromName: () => "do", get: () => stub } } as never;
  const call = async (path: string, init: { method?: string; body?: unknown } = {}) =>
    worker.fetch(new Request(`https://spaces/spaces/space-rt/${path}`, { method: init.method ?? "GET", headers: { "x-naelao-tenant-id": TENANT, "x-naelao-user-id": "owner", "x-naelao-role": "owner",
      "x-naelao-internal-token": await mintInternalToken(SECRET, TENANT) }, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) }), env, {} as ExecutionContext);
  return { agentCalls, instantiations,
    preview: () => call(`blueprints/${artifact.id}/activation-preview`),
    activate: () => call(`blueprints/${artifact.id}/activate`, { method: "POST", body: {} }) };
}

describe("template runtime profile routes (MS-51)", () => {
  it("preview states the plan floor and credits per hour and selects nothing", async () => {
    const h = await harness();
    const body = await (await h.preview()).json<{ runtime_profiles: Array<Record<string, unknown>> }>();
    expect(body.runtime_profiles).toMatchObject([{ project_id: "edit", image_profile: "video-editing", size_profile: "standard-2", status: "selected", minimum_plan: "growth" }]);
    expect(h.agentCalls.every(call => call.method === "GET")).toBe(true);
  });
  it("activation selects the approved image and size for the created Project through the existing owner route, at version 0", async () => {
    const h = await harness();
    const response = await h.activate();
    expect(response.status).toBe(201);
    expect(h.instantiations).toHaveLength(1);
    const put = h.agentCalls.filter(call => call.method === "PUT");
    expect(put).toHaveLength(1);
    expect(put[0]).toMatchObject({ path: "/spaces/space-rt/projects/proj-new/main-runtime-profile", body: { profile: "standard-2", image_profile_id: "video-editing", expected_version: 0 } });
    expect(put[0]!.headers.get("x-naelao-role")).toBe("owner");
    expect(await response.json()).toMatchObject({ runtimeProfiles: { applied: [{ project_id: "proj-new", project_label: "edit", image_profile: "video-editing", size_profile: "standard-2", status: "applied" }] } });
  });
  it("refuses activation before any Project is created when the plan cannot run the requested size", async () => {
    const h = await harness({ plan: "free", runtime: { imageProfile: "video-editing", sizeProfile: "standard-3" } });
    const response = await h.activate();
    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ error_code: "template_runtime_plan_required", runtime_profiles: [{ status: "blocked", reason: "plan_required", minimum_plan: "business" }] });
    expect(h.instantiations).toHaveLength(0);
    expect(h.agentCalls.some(call => call.method === "PUT")).toBe(false);
  });
  it("refuses a required runtime whose image profile is no longer approved and deployed", async () => {
    const h = await harness({ approved: [{ id: "base", capabilities: [], minimum_profile: "lite" }] });
    const response = await h.activate();
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error_code: "template_runtime_profile_unavailable", runtime_profiles: [{ reason: "image_profile_unavailable" }] });
    expect(h.instantiations).toHaveLength(0);
  });
  it("an optional runtime the plan cannot run is downgraded to the default runtime with the reason, and nothing is selected", async () => {
    const h = await harness({ plan: "free", runtime: { imageProfile: "video-editing", sizeProfile: "standard-4", required: false } });
    const response = await h.activate();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ runtimeProfiles: { decisions: [{ status: "downgraded", reason: "plan_required" }], applied: [] } });
    expect(h.agentCalls.some(call => call.method === "PUT")).toBe(false);
  });
  it("a failed selection leaves the Project on the default runtime and reports retry_required", async () => {
    const h = await harness({ putStatus: 403 });
    const response = await h.activate();
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ runtimeProfiles: { applied: [{ project_id: "proj-new", project_label: "edit", image_profile: "video-editing", size_profile: "standard-2", status: "retry_required", error_code: "status_403" }] } });
  });
  it("flag off: no preview field, no admission, no selection", async () => {
    const h = await harness({ flag: false, plan: "free", runtime: { imageProfile: "video-editing", sizeProfile: "standard-4" } });
    expect(await (await h.preview()).json()).not.toHaveProperty("runtime_profiles");
    const response = await h.activate();
    expect(response.status).toBe(201);
    expect(await response.json()).not.toHaveProperty("runtimeProfiles");
    // Only the existing assistant identity setup calls reach Agents; the image catalogue and profile route are untouched.
    expect(h.agentCalls.filter(call => call.path === "/container-images" || call.path.endsWith("/main-runtime-profile"))).toEqual([]);
  });
});
