"use client";

// Rehearse (dry run): the planned steps a bot would take for one request, from POST
// /spaces/:id/rehearsals. Every step comes from the bot's real loop with its actions intercepted;
// nothing here is invented and nothing was executed or sent.

import * as React from "react";
import "@/app/live-rehearsal.css";
import { rehearseBot, type RehearsalResult, type SessionCredentials } from "@/lib/api";
import { rehearsalStepCaption, rehearsalStepReason, rehearsalStepTitle } from "@/lib/rehearsal-format";

export interface RehearsalTarget { projectId?: string; agentId?: string; botName: string }

export function useRehearsal(spaceId: string, creds: SessionCredentials | null, target: RehearsalTarget | null) {
  const [prompt, setPrompt] = React.useState("");
  const [running, setRunning] = React.useState(false);
  const [result, setResult] = React.useState<RehearsalResult | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [ranPrompt, setRanPrompt] = React.useState<string | null>(null);
  const run = React.useCallback(async (override?: string) => {
    const text = (override ?? prompt).trim();
    if (!creds || !target || !text || running) return;
    setRunning(true);
    setError(null);
    try {
      const next = await rehearseBot(spaceId, creds, {
        prompt: text, bot_name: target.botName,
        ...(target.projectId ? { project_id: target.projectId } : {}),
        ...(target.agentId ? { agent_id: target.agentId } : {}),
      });
      setResult(next);
      setRanPrompt(text);
    } catch (cause) {
      setError(cause instanceof Error && cause.message ? cause.message : "The rehearsal couldn't run.");
    } finally {
      setRunning(false);
    }
  }, [creds, prompt, running, spaceId, target]);
  return { prompt, setPrompt, running, result, error, run, ranPrompt };
}

export function RehearsalStepsRow({ result }: { result: RehearsalResult }) {
  return (
    <>
      {result.steps.length ? (
        <ol className="lrh-steps" aria-label="Planned steps">
          {result.steps.map((step, index) => (
            <li key={index} className={`lrh-step${step.mode === "asks_you" ? " is-asks" : ""}`}>
              <span className="lrh-step-cap">{rehearsalStepCaption(index, step)}</span>
              <strong title={step.name}>{rehearsalStepTitle(step)}</strong>
              <span className="lrh-step-why">{rehearsalStepReason(step)}</span>
            </li>
          ))}
        </ol>
      ) : null}
      <p className="lrh-summary" role="status">{result.summary}</p>
      {result.error ? <p className="lrh-error">The dry run stopped early: {result.error}</p> : null}
    </>
  );
}
