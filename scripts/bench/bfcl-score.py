"""Scores bfcl-generate.mjs output with BFCL's own AST checker. Needs no key.
Usage: python3 bfcl-score.py <BFCL repo leaderboard dir> <results.json>"""
import json, sys, types

root, results_path = sys.argv[1], sys.argv[2]
sys.path.append(root)
# The checker only reads one flag from the model table; importing the real table would pull in every vendor SDK.
stub = types.ModuleType("bfcl_eval.constants.model_config")
stub.MODEL_CONFIG_MAPPING = {"naelao": types.SimpleNamespace(underscore_to_dot=True)}
sys.modules[stub.__name__] = stub
from bfcl_eval.constants.enums import Language
from bfcl_eval.eval_checker.ast_eval.ast_checker import ast_checker

data = json.load(open(results_path))
truth = {}
for category in ("simple_python", "multiple", "parallel"):
    for line in open(f"{root}/bfcl_eval/data/possible_answer/BFCL_v4_{category}.json"):
        row = json.loads(line)
        truth[row["id"]] = row["ground_truth"]
totals = {}
for row in data["results"]:
    try:
        valid = ast_checker(row["functions"], row["output"], truth[row["id"]], Language.PYTHON, row["category"], "naelao")["valid"]
    except Exception:
        valid = False
    for key in ("all", row["category"]):
        right, n = totals.get(key, (0, 0))
        totals[key] = (right + bool(valid), n + 1)
for key, (right, n) in totals.items():
    print(f"BFCL {data['model']} {key}: {right}/{n} = {right / n:.3f}")
