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

### Re-measure (2026-12-31, staging `6ca6ab2`, $0)

Same flow, 10 batches of 100 `echo hello` through the temporary route: **1,000 of 1,000 succeeded, p50 233 ms, p95
327 ms** (before: 425 / 558). Server-timed round trip. p95 is now under 400 ms; p50 is still over 150 ms. Reconnect was
not re-measured. The container needs `bubblewrap` installed: without it every command fails with
`bridge_bubblewrap_unavailable`.

## B19 computer use on staging (2026-12-31, $1.19)

`scripts/staging-b19-bench.mjs`, 10 tasks x 5 tries, this Linux container as the connected computer, default model GLM
5.3 Flash, staging at `8f0a15b`. Success is read from the page. No try was lost to infrastructure.

**33 of 50 passed (66%).** Median 142 s and 6 approved screen actions a try; $1.19 at credit price (includes margin).

| Task | click | dropdown | wizard | type | checkbox | read | tabs | sum | table | scroll |
|---|---|---|---|---|---|---|---|---|---|---|
| Passed of 5 | 5 | 5 | 5 | 3 | 3 | 3 | 3 | 3 | 2 | 1 |

16 of the 17 failures never touched the page. Main cause: the computer's environment card lists only
`storage:folder` even with screen control granted (`prebuilt/environments.ts` copies `machine.hardware.capabilities`),
so helpers report that screen use is not permitted. Also seen: the browser helper is sent, which lacks
`environment.list`; 3 tries hit the 7-minute limit. This is a small home-made task set, not OSWorld, and is not
comparable with published scores.

### After the card fix (2026-12-31, staging `973be92` and `6ca6ab2`, about $0.35)

Two more tries of each of the seven tasks that had failed: **11 of 14 passed** (type 2/2, read 2/2, tabs 2/2, sum 2/2,
checkbox 1/2, table 1/2, scroll 1/2). This does not replace the 33 of 50 baseline: it is a different, smaller sample of
only the harder tasks. One of the three failures (a scroll try) ran while staging was redeploying. Two further tries
were cut off by the check's own time limit and rerun; they are not counted. Two failures ended with the browser helper
asking the person for consent before touching the screen.

### After the helper fix (2026-12-31, staging `cfa9449`, $0.51)

Five tries of each task that still failed in the last retry: **checkbox 5/5, table 0/5, scroll 0/5.** No deploy ran
during it. Not comparable with the 33 of 50 baseline (three tasks only), which stands.

In 7 of the 10 table and scroll failures the bot reached the right button and clicked it 2 to 8 times: the page shows
no change after a click, so the bot tries again, and the check asks for exactly one click. The other three never
clicked. These pages give no feedback (the click task's check, unlike these, accepts repeats), so the two tasks
measure "does not repeat a click that seems to do nothing" as much as screen control. The check is unchanged.

2026-12-31 08:40 UTC, staging b46ce3035 (after the repeated-click fix 28c5abe): one try each, **table pass** (176,641
tokens, $0.0197 charged) and **scroll pass** (228,821 tokens, $0.0229 charged). One try each shows the fix can work,
not a rate; no full benchmark was run.
