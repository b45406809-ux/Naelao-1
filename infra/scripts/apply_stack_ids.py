#!/usr/bin/env python3
"""Fill the REPLACE_WITH_<STAGING|PROD>_* placeholders in worker Wrangler TOMLs with real resource IDs.

Wrangler has no variable substitution, so each worker TOML carries a clearly marked placeholder per
environment-scoped D1/KV binding. This script is the single place the owner supplies the IDs returned by
`wrangler d1 create` / `wrangler kv namespace create`. It only edits local files (no Cloudflare calls),
validates ID formats, then regenerates infra/environment/resource-map.json.

    python3 infra/scripts/apply_stack_ids.py --environment production --ids production-ids.json

ids JSON: {"d1": "<uuid>", "kv": {"QUOTA_CACHE": "<32 hex>", ...}}. Use --list to print the placeholders
still present, and --template to print a JSON skeleton for an environment.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKERS = ROOT / "workers"
TAGS = {"staging": "STAGING", "production": "PROD"}
D1_ID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$")
KV_ID = re.compile(r"^[0-9a-fA-F]{32}$")


def placeholder_pattern(environment: str) -> re.Pattern[str]:
    tag = TAGS[environment]
    return re.compile(rf'"REPLACE_WITH_{tag}_(D1|KV_([A-Z0-9_]+))_ID"')


def find_placeholders(environment: str, workers_dir: Path = WORKERS) -> dict[str, set[str]]:
    """Return {"d1": {...worker files}, "kv:<BINDING>": {...worker files}} for placeholders present."""
    found: dict[str, set[str]] = {}
    pattern = placeholder_pattern(environment)
    for path in sorted(workers_dir.glob("*/wrangler.toml")):
        for match in pattern.finditer(path.read_text(encoding="utf-8")):
            key = "d1" if match.group(1) == "D1" else f"kv:{match.group(2)}"
            found.setdefault(key, set()).add(path.parent.name)
    return found


def template(environment: str, workers_dir: Path = WORKERS) -> dict:
    found = find_placeholders(environment, workers_dir)
    return {
        "d1": "<wrangler d1 create output: database_id (uuid)>" if "d1" in found else None,
        "kv": {key[3:]: "<wrangler kv namespace create output: id (32 hex)>" for key in sorted(found) if key.startswith("kv:")},
    }


def apply(environment: str, ids: dict, workers_dir: Path = WORKERS) -> list[str]:
    errors: list[str] = []
    found = find_placeholders(environment, workers_dir)
    kv_ids = ids.get("kv") if isinstance(ids.get("kv"), dict) else {}
    values: dict[str, str] = {}
    if "d1" in found:
        value = ids.get("d1")
        if not isinstance(value, str) or not D1_ID.fullmatch(value):
            errors.append("d1 must be a UUID database_id")
        else:
            values["D1"] = value
    for key in sorted(k for k in found if k.startswith("kv:")):
        binding = key[3:]
        value = kv_ids.get(binding)
        if not isinstance(value, str) or not KV_ID.fullmatch(value):
            errors.append(f"kv {binding} must be a 32-character hex namespace id")
        else:
            values[f"KV_{binding}"] = value
    known = {key[3:] for key in found if key.startswith("kv:")}
    for binding in sorted(set(kv_ids) - known):
        errors.append(f"kv {binding} has no {environment} placeholder in any worker")
    distinct = list(values.values())
    if len(distinct) != len(set(distinct)):
        errors.append("every D1/KV resource must have its own distinct id")
    if errors:
        return errors
    pattern = placeholder_pattern(environment)
    for path in sorted(workers_dir.glob("*/wrangler.toml")):
        text = path.read_text(encoding="utf-8")
        updated = pattern.sub(lambda m: f'"{values["D1" if m.group(1) == "D1" else "KV_" + m.group(2)]}"', text)
        if updated != text:
            path.write_text(updated, encoding="utf-8")
    return []


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--environment", choices=sorted(TAGS), required=True)
    parser.add_argument("--ids", type=Path, help="JSON file with the created resource ids")
    parser.add_argument("--list", action="store_true", help="list placeholders still present")
    parser.add_argument("--template", action="store_true", help="print a JSON skeleton for the ids file")
    args = parser.parse_args()
    if args.template:
        print(json.dumps(template(args.environment), indent=2))
        return 0
    if args.list or not args.ids:
        found = find_placeholders(args.environment)
        for key, workers in sorted(found.items()):
            print(f"{key}: {', '.join(sorted(workers))}")
        print(f"{len(found)} placeholder resource(s) remain for {args.environment}")
        return 0 if not found else 1
    errors = apply(args.environment, json.loads(args.ids.read_text(encoding="utf-8")))
    if errors:
        for error in errors:
            print(f"- {error}", file=sys.stderr)
        return 1
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import validate_environment_resources as resources

    resources.MAP_PATH.write_text(json.dumps(resources.build_source_map(), indent=2) + "\n", encoding="utf-8")
    print(f"applied {args.environment} ids and regenerated infra/environment/resource-map.json")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
