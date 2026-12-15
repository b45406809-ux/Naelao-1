#!/usr/bin/env node
// W0.5: read a Space's own usage meter through the public API so a live QA run settles its spend
// ledger row from the app's usage rows (master spec 3.3) instead of from a guess.
//
//   node scripts/qa/usage-meter.mjs read  --space <id>            -> {"used_micros":…,"events":…}
//   node scripts/qa/usage-meter.mjs delta --space <id> --before <micros>
//
// Credentials come from the gitignored .env.qa-accounts (owner A by default) and are never printed.
import { pathToFileURL } from "node:url";
import { readEnvFile, API_ORIGIN } from "./browser/journey-adapter-staging.mjs";
import { createPublicApiClient } from "./seed/seed-public-api.mjs";

export const NAELAO_PRODUCT_ID = "5e6dd7ed-966d-40a6-8021-1cb90bd9c21e";

// The day window is the smallest one that is always populated; 5h can roll over mid-run.
export function meterReading(summary) {
  const windows = Array.isArray(summary?.window_usage?.windows) ? summary.window_usage.windows : [];
  const day = windows.find((entry) => entry.window === "day");
  const used = typeof day?.used_micros === "number" ? day.used_micros : null;
  return {
    used_micros: used,
    window_status: day?.status ?? "missing",
    events: Number(summary?.totals?.events ?? 0),
    cost_credits: Number(summary?.totals?.cost_credits ?? 0),
  };
}

export function meterDelta(before, after) {
  if (!Number.isFinite(before) || typeof after.used_micros !== "number") {
    return { actual_usd: null, reason: "meter_unavailable" };
  }
  const micros = Math.max(0, after.used_micros - before);
  return { actual_usd: micros / 1_000_000, used_micros_delta: micros };
}

function readFlags(argv) {
  const [command, ...rest] = argv;
  const flags = {};
  for (let index = 0; index < rest.length; index += 2) {
    if (!rest[index]?.startsWith("--")) throw new Error("usage_meter_usage");
    flags[rest[index].slice(2)] = rest[index + 1];
  }
  if (!["read", "delta"].includes(command) || !flags.space) throw new Error("usage_meter_usage");
  return { command, flags };
}

export async function runUsageMeter(argv, { env = readEnvFile(), fetcher = fetch } = {}) {
  const { command, flags } = readFlags(argv);
  const prefix = flags.account ?? "QA_ACCOUNT_1";
  const client = createPublicApiClient({ baseUrl: API_ORIGIN, productId: NAELAO_PRODUCT_ID, fetcher });
  await client.login(env[`${prefix}_EMAIL`], env[`${prefix}_PASSWORD`]);
  const reading = meterReading(await client.getUsage(flags.space));
  if (command === "read") return reading;
  return { ...reading, ...meterDelta(Number(flags.before), reading) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.stdout.write(`${JSON.stringify(await runUsageMeter(process.argv.slice(2)))}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : "usage_meter_failed"}\n`);
    process.exitCode = 1;
  }
}
