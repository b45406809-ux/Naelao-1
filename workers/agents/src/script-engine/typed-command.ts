// A command the person typed in the Terminal tab. It is a normal run of the bot, with its approvals, limits
// and "What it may run on" setting, except that nothing is decided by a model: the command runs as written.
import type { Reasoner, ReasonDecision } from "./loop.js";

/** "$ ls -la" from a person is a command. "$ 40 is too much" is not. */
export function typedCommand(message: string): string | undefined {
  return /^\$ +(?=[A-Za-z_.\/~(])([\s\S]+)$/.exec(message.trim())?.[1]?.trim();
}

const block = (text: string) => `\n\`\`\`\n${text.slice(-4000)}\n\`\`\``;

export function typedCommandReasoner(command: string): Reasoner {
  return {
    async decide({ priorSteps }): Promise<ReasonDecision> {
      const step = [...(priorSteps ?? [])].reverse().find((item) =>
        // The surface may record it under another name (a refusal); asking again would only loop.
        (item.params["commands"] ?? item.params["command"]) === command);
      if (!step) return { action: "run", name: "Bash", params: { commands: command } };
      // Parked for a person's yes: the loop words that for a model, so say it for the person.
      if (!step.ok && step.error?.startsWith("waiting on a human")) return { action: "answer", text: "This command needs your approval before it runs. Approve it and it will run." };
      if (!step.ok) return { action: "answer", text: `The command did not finish.${block(step.error ?? "")}` };
      const output = (step.output ?? {}) as { stdout?: unknown; stderr?: unknown; exit_code?: unknown; actual_tier?: unknown };
      const text = [output.stdout, output.stderr].filter((part): part is string => typeof part === "string" && part !== "").join("\n").trimEnd();
      const where = output.actual_tier === 6 ? " It ran on the cloud computer." : "";
      const failed = typeof output.exit_code === "number" && output.exit_code !== 0;
      return { action: "answer", text: `${failed ? `It stopped with exit code ${output.exit_code}.` : "Done."}${where}${text ? block(text) : ""}` };
    },
  };
}
