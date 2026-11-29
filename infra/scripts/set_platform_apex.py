#!/usr/bin/env python3
"""Rewrite the platform apex (default naelao.com) and vanity-portal apex (default naelao.app) in release config.

Workers read the apex at runtime from the PLATFORM_APEX / PORTAL_APEX vars (code defaults: naelao.com /
naelao.app), but Wrangler TOML cannot interpolate, so the hostnames in vars, routes, CORS lists and the
release manifest are literal. This script is the single place to change them: it rewrites those literals in
workers/*/wrangler.toml, infra/release/deployment-manifest.json, the two deploy workflows' shell-URL
defaults and apps/*/wrangler.toml, then regenerates infra/environment/resource-map.json. Local files only.

    python3 infra/scripts/set_platform_apex.py --apex example.com [--portal-apex example.page] [--dry-run]

Not rewritten on purpose: client-library defaults (packages/agentport-sdk, packages/agentport-cli), docs and
tests. Review the diff; the legacy unsuffixed top-level [vars] blocks are rewritten too, so run this only on
the branch that deploys the fresh stack.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEFAULT_APEX = "naelao.com"
DEFAULT_PORTAL_APEX = "naelao.app"
HOSTNAME = re.compile(r"^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$")


def targets(root: Path = ROOT) -> list[Path]:
    files = sorted(root.glob("workers/*/wrangler.toml")) + sorted(root.glob("apps/*/wrangler.toml"))
    files += [root / "infra/release/deployment-manifest.json"]
    files += [root / ".github/workflows/deploy-prod.yml", root / ".github/workflows/deploy-staging.yml"]
    return [path for path in files if path.is_file()]


def rewrite(text: str, apex: str, portal_apex: str) -> str:
    def replace(match: re.Match[str]) -> str:
        return apex if match.group(1) == "com" else portal_apex

    return re.sub(r"(?<![A-Za-z0-9_-])naelao\.(com|app)(?![A-Za-z0-9-])", replace, text)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--apex", default=DEFAULT_APEX)
    parser.add_argument("--portal-apex", default=DEFAULT_PORTAL_APEX)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    for label, value in (("--apex", args.apex), ("--portal-apex", args.portal_apex)):
        if not HOSTNAME.fullmatch(value):
            print(f"{label} must be a lowercase DNS domain such as example.com", file=sys.stderr)
            return 1
    changed = []
    for path in targets():
        text = path.read_text(encoding="utf-8")
        updated = rewrite(text, args.apex, args.portal_apex)
        if updated != text:
            changed.append(path.relative_to(ROOT).as_posix())
            if not args.dry_run:
                path.write_text(updated, encoding="utf-8")
    for name in changed:
        print(("would change " if args.dry_run else "changed ") + name)
    if changed and not args.dry_run:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import validate_environment_resources as resources

        resources.MAP_PATH.write_text(json.dumps(resources.build_source_map(), indent=2) + "\n", encoding="utf-8")
        print("regenerated infra/environment/resource-map.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
