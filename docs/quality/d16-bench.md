# D16 AgentPort benchmarks (D16.8.9)

## B21 event delivery (2026-12-28, local, $0)

`workers/agentport/src/b21-event-delivery.bench.test.ts` (100 events in CI, `B21_EVENTS=1000` in full): real route
and delivery code on SQLite with all webhook migrations, a simulated clock, every fifth push refused.

| Run | Pushes | Refused | Lost | p95 to arrival |
|---|---|---|---|---|
| 1,000 events, before | 1,250 | 250 | 0 | 240 s |
| 1,000 events, with one quick retry on the arrival push | 1,250 | 250 | 0 | 0 s simulated (about 1 s real: the pause) |

Target (0 lost, p95 ≤ 5 s): met for brief failures. A receiver that stays down is retried by the minute sweep with
doubling gaps, 50 notifications a sweep, so those events arrive minutes later. Not measured: real network latency.

## B20 grant safety (2026-12-28, local, $0)

10,000 generated paths against the server's grant check (`LocalTunnelDO.test.ts`) and 30 escape attempts against real
folders and links on Linux (`packages/bridge/test/grant-escapes.test.mjs`). The first run found two ways out, now fixed:

- The server compared a cleaned-up form of the path but the computer opens the text it is sent, so
  `/home/owner\project` or a look-alike letter passed for the granted folder.
- The computer checked only its own consented folders, so a link inside a granted folder led outside the grant
  (within what the computer's owner had consented to).

Escapes after the fix: 0. The second fix needs the updated `packages/bridge` program on the computer. Not run on
macOS or Windows.

## Real Linux computer (2026-12-28, Agent37)

`.github/workflows/agent37-check.yml` creates a throwaway Agent37 computer (2 vCPU, 4 GB, gVisor, Node 24), runs
the connector program's tests on it and deletes it; it runs when `packages/bridge` changes. 15 of 15 passed,
including the two bubblewrap sandbox tests that are skipped where bubblewrap is missing, and B20's 30 escapes.

The same run does one 10-minute job (`sleep 600` in the sandbox, through the program's own session and deadline
limits, against a stand-in hub): finished after 600 s. A command sent to the computer through Agent37's own API
took p50 0.39 s, p95 0.44 s; that is Agent37's path, not the Naelao tunnel, so it is not B18.

## Staging hub (2026-12-28)

`scripts/staging-computer-check.mjs` (synthetic account): enroll, connect, stay connected, revoke. It could not
work before today: the router had no route for the program's three addresses, signed-in users were refused on the
computer routes, the shared request-id step turned the WebSocket upgrade into a 500, and the program crashed on a
refused connection. Now passing: online 7.2 s after `connect` (19.5 s before the first heartbeat was sent at once).

## B18, connector's share (2026-12-30, $0)

`node scripts/qa/tunnel-overhead-bench.mjs`: 1,000 `echo` requests through the connector program, with a stand-in hub in
the same process, against running the command directly. Linux container.

| | p50 | p95 | Limit (p50 / p95) |
|---|---|---|---|
| Added by the connector | 6 ms | 8 ms | ≤150 ms / ≤400 ms |

Reconnect after a dropped connection, 5 times: 1.2–1.4 s (limit 5 s). **Not in this number:** Naelao's hub
(`LocalTunnelDO`), the network, and the cloudflared/ngrok comparison. The end-to-end run is below.

## B18 end to end on staging (2026-12-30, $0)

The real connector program on this Linux container against the staging hub, 1,000 `echo hello` commands timed by the
server, then 5 dropped connections (temporary staging route, removed afterwards).

| | First run | After the fixes (`215e62570`) | Limit |
|---|---|---|---|
| Commands failed | 59 of 1,000 | 0 of 1,000 | |
| Round trip p50 / p95 | 297 / 422 ms | 425 / 558 ms | ≤150 / ≤400 ms added |
| Reconnect | 12.5–13.3 s | 3.2–3.8 s | ≤5 s |

Fixed: the program closed its own connection every 285 s although heartbeats kept the session alive (the failures),
and the hub never answered the close, so the program waited 10 s before trying again. **Still over target:** the time
per command. Each one does two permission lookups in the database before it is sent; their share was not measured.
The cloudflared/ngrok comparison was not run.

## B19

**No baseline yet: the benchmark (10 tasks, 5 tries each) is written and not run.** 2026-12-31: the cloud session that
wrote it could not reach the staging hub (its network settings refuse `naelao-router-staging.crzzphillip.workers.dev`),
so no try reached the bot and nothing was spent. Run it from a session or machine that can reach staging.

Harness: `scripts/staging-b19-bench.mjs` (build and run lines are at the top of the file; it needs `xdotool`, `Xvfb` and
ImageMagick `import`). Tasks: click one of two buttons, type into one of two boxes, drop-down, checkboxes, scroll then
click, three-step form, read an amount, one table row, switch tab then save, add two numbers. Each is judged from the
page; the reading task is judged from the reply against a random amount. Local check without the bot: all ten pages
fail untouched and pass after the right actions.

The only live result so far is one try of one task: 2026-12-30 on staging (`b5093f8d1`),
`scripts/staging-screen-check.mjs` (click CONFIRM, then look again) passed, button clicked, 3 approvals, 165 s. Three
faults found on the way, fixed: the safety check withheld the screen (our own note in the result and the picture's
base64 read as an attack); a second look was served the first picture; the browser helper offered itself for the screen.
