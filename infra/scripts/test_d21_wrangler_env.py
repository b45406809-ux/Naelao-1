"""D21-04: wrangler TOML checks for the deployed fleet (spec D21.M4.5 and D21.M4.6).

The fleet is the WORKERS list in infra/scripts/deploy-all-workers.sh, read at test time so the two cannot drift.
Ruling R-D21-5: a worker's compatibility_date must be >= COMPAT_FLOOR (2026-09-29, the date the newest
deployed workers already run on). Cost if wrong: change the constant; the test then gates the fleet at a new floor.
Ruling R-D21-6: workers_dev=false everywhere except the staging router, which keeps its workers.dev hostname until
its custom domain exists (wrangler.toml comment at [env.staging]); that exception must be written explicitly.
"""

import re
import tomllib
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DEPLOY_SCRIPT = ROOT / "infra/scripts/deploy-all-workers.sh"
COMPAT_FLOOR = "2026-09-29"
WORKERS_DEV_EXCEPTIONS = {("router", "staging")}
ENV_NAMES = ("staging", "production")


def fleet() -> list[str]:
    text = DEPLOY_SCRIPT.read_text(encoding="utf-8")
    block = re.search(r"WORKERS=\((.*?)\)", text, re.S).group(1)
    return re.findall(r"[a-z][a-z0-9-]*", block)


def load(worker: str) -> dict:
    return tomllib.loads((ROOT / "workers" / worker / "wrangler.toml").read_text(encoding="utf-8"))


def effective_workers_dev(config: dict, env: str | None) -> bool:
    """Wrangler: an environment's value wins, then the top-level value, then the default (true)."""
    if env is not None and "workers_dev" in config.get("env", {}).get(env, {}):
        return config["env"][env]["workers_dev"]
    return config.get("workers_dev", True)


def binding_ids(config: dict, env: str) -> dict[str, str]:
    """Every resource identifier declared in one environment block, keyed by a readable binding name."""
    block = config.get("env", {}).get(env, {})
    ids: dict[str, str] = {}
    for row in block.get("d1_databases", []):
        ids[f"d1:{row['binding']}"] = row["database_id"]
    for row in block.get("kv_namespaces", []):
        ids[f"kv:{row['binding']}"] = row["id"]
    for row in block.get("r2_buckets", []):
        ids[f"r2:{row['binding']}"] = row["bucket_name"]
    for row in block.get("hyperdrive", []):
        ids[f"hyperdrive:{row['binding']}"] = row["id"]
    return ids


class WranglerFleetTests(unittest.TestCase):
    def test_fleet_list_is_the_21_launch_workers(self):
        self.assertEqual(len(fleet()), 21)

    def test_workers_dev_is_false_except_the_staging_router(self):
        failures = []
        for worker in fleet():
            config = load(worker)
            # deploy-worker.sh always passes --env, so the named environments are what ships.
            for env in ENV_NAMES:
                scope = env
                value = effective_workers_dev(config, env)
                if (worker, env) in WORKERS_DEV_EXCEPTIONS:
                    if value is not True or "workers_dev" not in (config.get("env", {}).get(env, {}) if env else config):
                        failures.append(f"{worker} {scope}: staging router must set workers_dev = true explicitly")
                elif value is not False:
                    failures.append(f"{worker} {scope}: workers_dev must be false")
        self.assertEqual(failures, [])

    def test_compatibility_date_is_not_older_than_the_floor(self):
        failures = [
            f"{worker}: compatibility_date {load(worker).get('compatibility_date')} < {COMPAT_FLOOR}"
            for worker in fleet()
            if str(load(worker).get("compatibility_date", "")) < COMPAT_FLOOR
        ]
        self.assertEqual(failures, [])

    def test_staging_and_production_never_share_a_resource_id(self):
        failures = []
        for worker in fleet():
            config = load(worker)
            staging = binding_ids(config, "staging")
            production = binding_ids(config, "production")
            for name, value in staging.items():
                if name in production and production[name] == value:
                    failures.append(f"{worker}: {name} has the same id in staging and production")
            shared = set(staging.values()) & set(production.values())
            if shared:
                failures.append(f"{worker}: staging and production share resource id(s) {sorted(shared)}")
        self.assertEqual(failures, [])

    def test_env_vars_are_repeated_per_environment(self):
        # Wrangler does not merge [vars] across environments, so each named env must declare its own vars.
        failures = []
        for worker in fleet():
            config = load(worker)
            if "vars" not in config:
                continue
            for env in ENV_NAMES:
                if "vars" not in config.get("env", {}).get(env, {}):
                    failures.append(f"{worker}: [env.{env}] has no vars table; top-level vars are not inherited")
        self.assertEqual(failures, [])


if __name__ == "__main__":
    unittest.main()
