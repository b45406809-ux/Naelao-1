#!/usr/bin/env python3
"""NPB-1 comparison: the same thirty tasks through a CrewAI hierarchical crew on the same model and routing.

  pip install crewai   (in a virtual environment)
  planning-npb1-crewai.py N OUT.jsonl

Needs OPENROUTER_API_KEY and NPB1_MAX_USD (stop once the key has spent this much). CrewAI's usage reporting is off.
"""
import importlib.util, json, os, sys, time, urllib.request

os.environ.update(CREWAI_DISABLE_TELEMETRY="true", CREWAI_TRACING_ENABLED="false", OTEL_SDK_DISABLED="true", CREWAI_DISABLE_TRACKING="true")

from crewai import LLM, Agent, Crew, Process, Task  # noqa: E402

here = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("npb1", os.path.join(here, "planning-npb1.py"))
npb1 = importlib.util.module_from_spec(spec)
spec.loader.exec_module(npb1)

# OPENROUTER_CHEAPEST_PROVIDER_ROUTING in billing-core: what Naelao's own runs send.
ROUTING = {"sort": "price", "require_parameters": True, "quantizations": ["fp8", "fp16", "bf16", "unknown"],
           "preferred_min_throughput": {"p90": 50}, "preferred_max_latency": {"p90": 3}}


def spent():
    request = urllib.request.Request("https://openrouter.ai/api/v1/key", headers={"authorization": "Bearer " + os.environ["OPENROUTER_API_KEY"]})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)["data"]["usage"]


def main(limit, path):
    cap, start = float(os.environ["NPB1_MAX_USD"]), spent()
    done = set()
    if os.path.exists(path):
        with open(path) as handle:
            done = {json.loads(line)["id"] for line in handle}
    for row in [r for r in npb1.tasks() if r["id"] not in done][:limit]:
        began = time.time()
        out = {"id": row["id"], "status": "completed", "passed": False, "tokens": 0}
        reply = ""
        # A new model object per task, so its token count is this task's alone.
        llm = LLM(model="openrouter/z-ai/glm-5.3-flash", api_key=os.environ["OPENROUTER_API_KEY"], max_tokens=4000,
                  context_window_size=128000, extra_body={"provider": ROUTING})
        try:
            workers = [Agent(role="Bookkeeper", goal="Get every figure right", backstory="Careful with sums.", llm=llm, max_iter=4),
                       Agent(role="Writer", goal="Draft short, clear messages", backstory="Writes for a small business.", llm=llm, max_iter=4)]
            work = Task(description=row["prompt"], expected_output="The answer, ending with the requested lines.")
            crew = Crew(agents=workers, tasks=[work], process=Process.hierarchical, manager_llm=llm, verbose=False)
            result = crew.kickoff()
            reply, out["tokens"] = str(result), int(result.token_usage.total_tokens or 0)
        except Exception as error:  # a failed crew is a failed task, recorded with its kind
            out["status"] = f"error {type(error).__name__}: {str(error)[:120]}"
        out["passed"], out["seconds"] = npb1.passes(reply, row["expected"]), round(time.time() - began)
        with open(path, "a") as handle:
            handle.write(json.dumps({**out, "reply": reply[-800:]}) + "\n")
        used = spent() - start
        print(json.dumps(out), "spent", round(used, 3), flush=True)
        if used >= cap or not out["tokens"]:
            print("stopping: " + ("budget reached" if used >= cap else "no model call was made"))
            break


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(int(sys.argv[1]), sys.argv[2])
