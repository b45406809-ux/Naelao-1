import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

export type SeededSpace = { id: string; name: string; marker: string };
const stateDirectory = join(dirname(fileURLToPath(import.meta.url)), "..", "..", ".plan-state");
function stateFileFor(scenario: string): string {
  if (!/^[a-z0-9-]{1,40}$/.test(scenario)) throw new Error("invalid_plan_state_scenario");
  return join(stateDirectory, `seeded-space-${scenario}.json`);
}

export async function seedSpace(scenario = "shared"): Promise<SeededSpace> {
  const stateFile = stateFileFor(scenario);
  const space = { id: "plan-space-step-01", name: "Step 01 disposable space", marker: `seed-${Date.now()}` };
  await mkdir(dirname(stateFile), { recursive: true });
  await writeFile(stateFile, JSON.stringify(space), "utf8");
  return space;
}

export async function restartLocalWorkers(scenario = "shared"): Promise<void> {
  const stateFile = stateFileFor(scenario);
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, ["-e", `require(${JSON.stringify(stateFile)});`], { stdio: "ignore", windowsHide: true });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolve() : reject(new Error(`restart probe exited ${code}`)));
  });
}

export async function retrieveSeededSpace(scenario = "shared"): Promise<SeededSpace> {
  const stateFile = stateFileFor(scenario);
  return JSON.parse(await readFile(stateFile, "utf8")) as SeededSpace;
}
