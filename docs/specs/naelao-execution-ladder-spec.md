# Naelao Execution Ladder: implementation spec

**Kitesurf → Browser Run Chromium → Container (CLI) → Container (Desktop)**

**Status:** Draft for review. Implementation spec for D08b.M3 (browser), D08.M5 (computers), D10.M2/M3/M6 (metering, admission, wallet). Builds on [naelao-browser-runtime-spec-review-v2.md](./naelao-browser-runtime-spec-review-v2.md), which owns the Notte question, policy classes P1/P2 and the login vault. This document does not authorize implementation, deployment, provisioning or spend, and does not change Wave 1 order.
**Code baseline:** `b45406809-ux/Naelao-1` @ `6a4d2250`. Provider facts checked 2026-12-09 (sources in §16).

---

## 0. Answers to the two quick questions

### Can a CLI login be used by the desktop in the same container?

**Yes, as long as both run in the same container, as the same Linux user, with the same `HOME`.** That is how this spec builds it: a bot has one container, CLI and desktop are two modes of it, and both run as the existing guest user (`runtime`, UID 10001, `HOME=/home/runtime`, `workers/agents/container/process-supervisor.mjs:12`). A token that `gh auth login` writes to `~/.config/gh/` is readable by a terminal or app on the desktop, and the reverse is also true.

Four caveats the spec handles:

1. **CLI login is not browser login.** Logging `gh` in does not sign Chromium into github.com, and a Chromium sign-in does not log `gh` in. They are different stores. The spec keeps browser state in the website vault and CLI state in a new credential vault (§7).
2. **Keyrings.** Tools that save to the OS keyring (libsecret/gnome-keyring) need one shared D-Bus session. The image runs a single session bus and keyring for the guest user, started before both the CLI supervisor and the desktop, so both see the same keyring. Tools are configured to prefer file storage where they allow it.
3. **It only lasts while the container runs.** The container disk is wiped on stop. Today's private-state backup deliberately **refuses** `.config`, `.ssh`, `.aws`, `credentials`, `tokens`, `cookies`, `sessions` and `browser-profile` paths (`container/private-state-path.mjs:7`), and snapshots can't be deleted once taken. So credentials persist through a dedicated sealed credential vault, never through backups or snapshots (§7).
4. **Whoever is at the keyboard can use it.** When the AI drives, it can use every credential in the container; when a person takes over, so can they. The UI says so before takeover and before a login is saved (§9.6).

### Cloudflare Containers concurrency limits, for many bots

**Cloudflare's account defaults (limits page, updated 2026-12-03):** 15,000 concurrent vCPU, 60 TiB concurrent memory, 300 TB concurrent disk. These are defaults that Cloudflare raises on request. Per instance, the maximum is 4 vCPU / 12 GiB / 20 GB. Image storage is 50 GB per account. There is no published instance count or start-rate cap; Cloudflare's own burst test started 100,000 containers in 5.4 s.

| Bot computer size | Bound by | Concurrent awake computers at default limits |
|---|---|---|
| standard-1 (½ vCPU, 4 GiB): CLI | memory | ≈ 15,000 |
| standard-2 (1 vCPU, 6 GiB): CLI + light desktop | memory | ≈ 10,000 |
| standard-3 (2 vCPU, 8 GiB): desktop with browser | vCPU | ≈ 7,500 |
| standard-4 (4 vCPU, 12 GiB): heavy desktop | vCPU | ≈ 3,750 |

Only **awake** containers count, and bot computers sleep after short idle windows, so thousands of registered bots fit comfortably.

**Naelao's own limits bind long before Cloudflare's:**

- `DYNAMIC_CONTAINER_MAX_INSTANCES = "5"` in every environment (`workers/agents/wrangler.toml:404, 472, 543`), and the code rejects any value above **100** (`DynamicSandboxDO.ts:505-506`).
- Plan caps per tenant: free 1, growth/starter 3, business/pro 10, enterprise 25 concurrent containers (`packages/entitlements/src/index.ts:239-242`).
- Every admission goes through **one** global Durable Object (`idFromName("dynamic-container-capacity")`, `DynamicSandboxDO.ts:486`). A single Durable Object handles requests one at a time, so at thousands of bots it becomes the bottleneck and a single point of failure.

§11 replaces these with memory-based, sharded admission.

---

## 1. Goals and non-goals

**Goals**
- One browser tool and one computer tool. The planner asks for capabilities; Naelao picks the **lowest rung** that can do the job.
- Each bot gets one computer that can run as a CLI or a desktop, turned on and off automatically, keeping state across stops.
- A person can watch, take control and hand control back at any time. The AI can ask for help.
- The AI can drive the desktop with Claude computer use.
- Every rung meets the browser and network contract (P1) or is explicitly labeled weaker (P2) with owner consent.
- Cost is reserved before work, metered while it runs, and capped per plan.

**Non-goals (this spec)**
- Notte (see v2 §3.5). Agent37 large/always-on tier and BYO (v2 §3.6 B2) stay as they are.
- GPUs, audio, video calls, Windows or macOS desktops.
- Running untrusted third-party code from other tenants in a bot's computer.

---

## 2. The ladder

| Rung | Engine | Use when the job needs | Not for | Policy | Typical start | Cost basis |
|---|---|---|---|---|---|---|
| **R0** | fetch / search | Public text, APIs | Anything rendered by JS | P1 | ms | per call |
| **R1** | **Kitesurf** (Browser Run) | Read-only navigation, DOM, screenshots of JS pages | Login, forms, bot challenges, WebGL, video | P1 | ~1 s | free in beta |
| **R2** | **Browser Run Chromium** | Clicks, typing, forms, pixel screenshots, vault login | Local files, CLIs, desktop apps | P1 | ~1–3 s | $0.09/h after 10 h/month |
| **R3** | **Container, CLI mode** | Terminal, installed tools, scripts, builds, local files, CLI logins | GUI apps | P1 after Gate C3 | ~1–3 s (base image) | per-second CPU/RAM while awake |
| **R4** | **Container, Desktop mode** | GUI apps, a real browser next to local files and CLIs, human takeover, AI computer use | Work needing more than 4 vCPU / 12 GiB | P1 after Gate C3 | measured at Gate D0 | as R3, larger size |
| R5 (outside this spec) | Agent37 large tier / BYO, Local Agent tunnel | Large or always-on machines, the customer's own machine | — | P2 unless proxied | up to 3 min (Agent37) | per v2 |

### 2.1 Selection rules

1. **Pick the lowest rung that has every required capability.** Capabilities are: `read`, `interact`, `visual`, `login`, `files`, `terminal`, `gui`, `takeover`, `computer_use`, plus `size`.
2. **Decide once, at open.** Store the rung and the reason in the run receipt.
3. **Climbing is a new session, not a carry-over.** Going from R1/R2 to R4 closes the browser session. Login state reaches the new rung only through the website vault (§7.1). R1 → R2 may stay in place, as today (`BrowserSessionDO.ts:167, 241-247`).
4. **Never climb for convenience.** A browser-only job never starts a computer. A computer that is already awake for the same bot and job **may** be reused for browser work (it costs nothing extra).
5. **Never descend mid-session** from an interactive or logged-in session.
6. **R3 vs R4 is a mode of the same computer, not a different computer.** Switching mode is §5.3.

### 2.2 Code

- New `executionRungFor(capabilities, context)` in `packages/agent-sdk/src/browser-runtime.ts`, next to `browserEngineFor` (which stays as the R1/R2 selector). Returns `{rung, size, reason}` or throws `execution_capability_unavailable`.
- A matrix test covering every capability combination (extends the existing `browserEngineFor` matrix test from D08b.M3.b).

---

## 3. R1 and R2: browser rungs (summary)

Unchanged from today and from v2 §3.1–3.4:

- `BrowserSessionDO` owns scope, approvals, the action journal, observation handles, interception, redaction and screenshots.
- R1 Kitesurf for `read`. R2 Chromium for `interact`, `visual`, `login`, with Naelao-sealed website profiles injected per authorized origin.
- Bot challenge → stop with `browser_challenge_encountered`; offer escalation to R4 **with human takeover**, never automatic solving.
- Optional later: expose R2 to the model through Claude's `browser_toolset_20260801` (Naelao runs the browser; members such as `navigate`, `read_page`, `left_click` map onto the existing observe/act contract). Not required for this spec.

**One addition:** when R2 can't finish because the site needs a person (login with 2FA, consent screen), the run may request **takeover**. R2 has no display, so that request climbs to R4 with a vault-seeded browser (§9).

---

## 4. The bot computer (R3 and R4)

### 4.1 Identity and placement

- **One computer per project bot.** The repo's `DynamicSandboxDO` is already one container per project (`sandbox:{space}:{project}`, `SandboxRuntimeBase.ts` header), and Naelao's project bot is one per project (`space-computer.ts:53`). The bot computer **is** an extension of `DynamicSandboxDO`, not a new class.
- Threads of the same project share the computer. CLI executions can run in parallel (existing execution queue). The **display** has one controller at a time (§9.2).
- **Member-private desktop** (optional, entitlement-gated): the same class addressed `computer:{space}:member:{memberId}`. It needs its own identity design (who may grant the AI access to it) before build.
- Distinct tenants never share a container. Each container runs in its own VM per Cloudflare's runtime.

### 4.2 Image

Extend `workers/agents/Dockerfile.sandbox` into two pinned images that share a base layer:

| Image | Adds | Used by |
|---|---|---|
| `naelao-cli` | Current base (node, python, ffmpeg, poppler); `dbus`, `gnome-keyring` (headless), common CLIs allowed by plan | R3 |
| `naelao-desktop` | `naelao-cli` + Xvfb, a light WM (fluxbox, already present), `x11vnc`, `websockify`, **`novnc`** (missing today: `start.sh` serves `/usr/share/novnc` but the Dockerfile only installs `websockify`), Chromium, a terminal emulator, fonts | R4 |

Rules:
- Pin by digest (`CLOUDFLARE_IMAGE_PIN`, `dynamic-containers.ts`). Keep `naelao-desktop` lean; measure its cold start at Gate D0.
- **Fix today's always-on display:** `start.sh` starts Xvfb and fluxbox on every container, including CLI-only runs. Move display processes behind the supervisor so CLI mode starts none of them.
- `x11vnc` listens on localhost only (`-localhost`), with two instances: `5900` (control) and `5901` (`-viewonly`). Only the supervisor can reach them; the guest UID can't (bind as root plus a firewall rule, or use UNIX sockets with root-only permissions).
- Chromium launches as the guest user with `--user-data-dir=/home/runtime/.naelao/browser` and `--remote-debugging-pipe` (no TCP DevTools port), supervised by the browser daemon (§10.3).
- New code must use the native `ctx.container` API; Cloudflare's legacy `Container`/`Sandbox` classes get no updates after 2026-12-31.

### 4.3 Sizes

| Mode | Default | Max by plan (existing `getExecutionLimits`) |
|---|---|---|
| CLI | standard-1 (½ vCPU, 4 GiB) | free standard-1, growth standard-2, pro standard-3, enterprise standard-4 |
| Desktop | standard-3 (2 vCPU, 8 GiB) | needs at least standard-2; desktop is unavailable on free unless the plan changes |

Sizes are hypotheses until the §15 benchmark measures peak memory with Chromium and one GUI app.

---

## 5. Lifecycle: turning the computer on and off

### 5.1 States

```
          ┌─────────── job / user "turn on" ───────────┐
          ▼                                            │
  OFF ──► STARTING ──► READY_CLI ◄──► READY_DESKTOP ───┤
   ▲          │            │               │           │
   │      start fail       └──► DRAINING ◄─┘           │
   │          ▼                   │                    │
   └──── RECONCILE ◄── CHECKPOINTING ◄────────────────-┘
                         (idle, user "turn off", budget, revoke,
                          air-gap, SIGTERM from host, rollout)
```

Each state lives in the bot DO's storage with a **generation** number (existing `workspace_runtime_generation`) and a lease fencing token. Every transition is idempotent and journaled before the provider call, as `DynamicSandboxDO` already does for capacity (`DynamicSandboxDO.ts:509-520`).

| State | Meaning | Billing |
|---|---|---|
| OFF | No container. DO and vaults hold state. | none |
| STARTING | Capacity admitted; `ctx.container.start()` called; waiting for the harness health check | yes |
| READY_CLI | Harness up; no display processes | yes (small size) |
| READY_DESKTOP | Display, browser daemon and VNC up | yes (larger size) |
| DRAINING | No new work; waiting for in-flight executions and actions to commit (bounded) | yes |
| CHECKPOINTING | Harvest credentials and browser state to vaults; publish approved outputs to R2; optional snapshot | yes |
| RECONCILE | A start, stop or checkpoint outcome is unknown; resolve before any retry | no new work |

### 5.2 What turns it on

- A job whose rung is R3/R4 (the normal path). The run waits in a fair queue if capacity is full (§11).
- A person pressing **Turn on** (CLI or Desktop) in the computer panel.
- A takeover request from the AI or a person (§9).
- Never: browser-only jobs, scheduled health checks, or opening the panel to look at it.

### 5.3 Switching CLI ↔ Desktop

- **CLI → Desktop, same size allowed:** the supervisor starts the display stack, keyring session is already shared, browser daemon starts with the vault-seeded profile. No restart; files, processes and CLI logins stay.
- **CLI → Desktop, needs a bigger size:** instance size can't change on a running container. Drain → checkpoint → stop → start at the new size → restore (§6). Running processes do not survive; the UI says "restarting your computer at a larger size (about N seconds)" before doing it, and asks if a person started it.
- **Desktop → CLI:** stop the display stack after the controller lease is released and no takeover is open. Size stays until the next stop (no restart just to shrink).

### 5.4 What turns it off

| Trigger | Window (proposed; tune from metrics) | Behavior |
|---|---|---|
| CLI idle, no task | 60 s (existing `BASE_IDLE_WINDOW_MS`) | checkpoint → stop |
| Desktop idle, AI only | 5 min | checkpoint → stop |
| Person connected (watching or controlling) | never idle-stops while input or a viewer is active; **hard cap 60 min** per takeover, warning at 50 | extend in 30 min steps on request, within budget |
| Person "Turn off" | immediate | drain (max 30 s) → checkpoint → stop |
| Budget or plan cap reached | immediate after warning | drain → checkpoint → stop; jobs fail with `computer_budget_exhausted` |
| Grant or profile revoked; Space air-gap | immediate | **no harvest** of revoked state; stop; discard snapshot reference |
| Host maintenance (`SIGTERM`) or rollout | as fast as possible | supervisor traps SIGTERM → fast checkpoint (credentials and dirty workspace files first) → exit; uncertain work → RECONCILE |
| Scope deadline | at deadline | as idle |

`setInactivityTimeout` is capped at 6 h and is lost if the DO restarts; the DO re-sets it in its constructor when a container is running, and the alarm (existing `idleAlarm`) remains the source of truth.

### 5.5 Start sequence (R3 and R4)

1. Admission: Space and plan caps, budget reservation (§12), capacity lease with fencing token (§11).
2. Choose image (`naelao-cli` or `naelao-desktop`) and size. If a compatible snapshot exists and snapshots are enabled for this mode, start from it; otherwise from the image.
3. Register egress intercepts **before** `start()` (they last only for the container's lifetime): `enableInternet: false`, a hostname intercept per approved package host (existing `TRUSTED_PACKAGE_HOSTS`), and `interceptOutboundHttps("*")` + `interceptAllOutboundHttp` to the **policy Worker** (§8).
4. `ctx.container.start({ image | containerSnapshot, instance, enableInternet: false, env, labels })`.
5. Wait for the harness health endpoint (it returns before the container is ready).
6. Restore: workspace inputs from R2 (checked handoff), CLI credentials from the credential vault (§7.2), browser state from the website vault (desktop only).
7. Desktop only: start display stack, keyring, browser daemon, VNC servers.
8. Mark READY and release any queue position.

---

## 6. State: what survives a stop

| State | Where it lives | Survives stop? | How it comes back |
|---|---|---|---|
| Project files | **R2 (canonical)** via checked Workspace Coordinator handoff | yes | staged at start / on demand |
| Small private settings | Private-state backup (encrypted R2, ≤ 20 paths, 128 KiB/file, 512 KiB total; secrets **denied**) | yes | restored at start |
| CLI credentials | **Credential vault** (new, §7.2) | yes | injected at start, harvested at checkpoint |
| Browser logins | **Website vault** (`WebsiteProfileDO`, §7.1) | yes | injected per authorized origin |
| Installed tools | Image (preferred) or snapshot | yes | image pin / snapshot restore |
| Anything else on disk | Snapshot only, if enabled | up to 30 days after last restore | restore; otherwise lost |
| Running processes, open windows, terminal scrollback, in-memory state | nowhere | **no** | apps relaunch; the AI is told what was open |
| Action journals, receipts, leases | DO storage / D1 | yes | — |

**Snapshot rules** (snapshots: public beta; filesystem only; tied to image version; implicit 30-day TTL refreshed on restore; **no list or delete API**):

- Snapshots are an **accelerator**, never the only copy of anything.
- **Never snapshot credentials or browser profiles.** Before `snapshotContainer()`, the supervisor deletes the credential vault paths, the keyring file and the Chromium profile directory. Because snapshots can't be deleted, anything in one would outlive a revocation for up to 30 days.
- **Desktop mode: snapshots off by default**, because a person may have typed personal data into apps that we can't scrub reliably. Opt-in per Space with that warning.
- Keep the existing restore guards (fingerprint, owner, image digest, profile, generation; `DynamicSandboxDO.ts:136-144`) and the existing `provider_snapshot_purge_not_supported` erasure status. Erasure reports must say snapshots expire rather than claim deletion.

---

## 7. Credentials and logins

### 7.1 Website logins (browser)

Unchanged from v2 §3.4: `WebsiteProfileDO` is the source of truth, sealed per profile, filtered to authorized origins, single writer with a fencing token. For R4 the browser daemon injects cookies and localStorage at browser start and harvests at checkpoint, exactly as `BrowserSessionDO` does for R2.

### 7.2 CLI credentials (new)

Three methods, in order of preference:

1. **Egress injection (preferred; the container never sees the secret).** The CLI gets a placeholder token (for example `GH_TOKEN=naelao-placeholder`). The policy Worker's HTTPS intercept replaces the placeholder with the real secret for the matching host only, with `redirect: "manual"` so it can't follow redirects to other hosts. Works for any tool that sends a bearer token or basic auth to a known host (GitHub, npm, PyPI, cloud APIs, Anthropic).
2. **Vault-restored files.** For tools that must hold state on disk (OAuth device logins, `gcloud`, `az`, `kubectl` configs), a **credential vault** (new `CredentialVaultDO`, or a new kind in `WebsiteProfileDO`) stores a sealed bundle per bot per tool. A registry lists each supported tool's paths (for example `gh` → `~/.config/gh/hosts.yml`). Bundles are written at start (mode 600, guest-owned) and harvested at checkpoint if changed. Same fencing, revocation and erasure rules as website profiles.
3. **Session-only.** Anything not in the registry stays only while the container runs and is gone at stop. The UI tells the person "this login will last until the computer turns off" and offers "save this login" only for registry tools.

Rules:
- A bot never inherits a member's personal credentials. A member saving a login into a bot's vault is an explicit grant shown in Space settings.
- Revocation: bump generation → stop any container holding it → discard harvests with the old generation.
- Secrets never appear in logs, screenshots sent to the model (best effort; see §9.6), receipts or snapshots.

### 7.3 Sharing between CLI and desktop

Both modes run in one container as UID 10001, `HOME=/home/runtime`, one D-Bus session bus and one unlocked keyring started by the supervisor before either mode. Consequences:

- A CLI login is usable from the desktop terminal and desktop apps, and vice versa (§0).
- A browser login and a CLI login stay separate; a tool that opens a browser for OAuth (`gh auth login --web`) opens the desktop's Chromium, and the token lands in the CLI's store.
- In CLI-only mode with no display, OAuth device-code flows show a code and URL; the person completes them on their own device or via takeover.

---

## 8. Network policy for R3 and R4

Cloudflare Containers enforce egress natively; this is what makes R3/R4 meet P1.

- `enableInternet: false` always. With it off, only intercepted traffic leaves the container and DNS resolves only intercepted hosts (so DNS can't carry data out).
- Intercepts are limited to **128 entries** per container (a hostname uses 2). Don't register one per allowed origin. Register specific package hosts first, then `interceptOutboundHttps("*")` and `interceptAllOutboundHttp` to a **policy Worker** that decides each request in code.
- The policy Worker applies the same checks as `BrowserSessionDO`: `authorizedOrigins` for the job, SSRF and private-IP rules, the Space air-gap (`isSpaceNetworkEgressDenied`), per-host credential injection (§7.2), size and rate limits, and denial logging into the run receipt.
- Only HTTP and HTTPS can leave. Raw TCP, UDP, SSH and other ports are blocked by construction. Git over SSH is unsupported; use HTTPS with injection.
- The container trusts Cloudflare's intercept CA at start (already done in `start.sh`). Apps with their own pinned certificates will fail; that's acceptable and reported as `egress_tls_pinned`.
- Intercepts can't be removed while a container runs. A policy change (air-gap, revocation) swaps in a deny handler immediately and restarts the container at the next safe point (existing behavior, `SandboxRuntimeBase.ts:847-853`).

**Gate C3** proves this from inside both modes: unlisted host, private IP, raw TCP, UDP and DNS lookups for unlisted hosts all fail; allowed HTTPS works; injected credentials never appear inside the container.

---

## 9. Control: watch, take over, hand back

### 9.1 Who can control what

| Actor | Can | Needs |
|---|---|---|
| AI (the bot) | Drive the desktop and CLI within the job's scope | Controller lease |
| Person with access to the project (owner/editor) | Watch; take control; give back; turn on/off | Project role + named takeover grant |
| Viewer role | Watch only | Project role |
| Anyone else | Nothing | — |

### 9.2 Controller lease

- The bot DO holds a single **controller lease** for the display and keyboard: `{holder: ai | person:<id>, since, fencing}`.
- **A person always preempts the AI.** On takeover: the AI's in-flight action finishes or is cancelled (journal marks it), the agent loop pauses, and any AI action arriving afterwards gets `computer_user_has_control`.
- **The AI never preempts a person.** It can only request control back.
- CLI executions are not blocked by takeover unless the person chooses "pause the AI completely".
- One controlling person at a time; others may watch.

### 9.3 Takeover flows

| Flow | Start | End |
|---|---|---|
| **Person takes over** | Person presses "Take control" in the computer panel | Person presses "Give back to AI" or "Stop" |
| **AI asks for help** | AI calls `computer.request_takeover({reason})` for login, 2FA, CAPTCHA, payment, consent or "I'm stuck"; the run pauses; the person is notified with the reason | Person gives back; AI resumes |
| **Watch only** | Anyone with access opens the panel while the computer is on | Close |
| **Escalation from a browser rung** | R2 hits a login or challenge it can't pass | The run climbs to R4 with the vault-seeded browser on the same URL, then the AI asks for help |

**Give back:** the panel asks one optional line ("what did you do?"). The AI receives a system note: who controlled the computer, for how long, the person's line, the current window list and a fresh screenshot. The AI must take a fresh screenshot before its next action; any observation from before the takeover is invalidated (same rule as browser observation revisions).

**Timeouts:** idle control for 10 min → prompt the person; no answer in 5 min → control returns to "paused" (neither drives) and the run waits up to its deadline. Hard cap 60 min per takeover (§5.4).

### 9.4 The viewer (VNC) path

```
person's browser ──WSS──► Naelao Worker (auth: session + project role + takeover grant)
                              │
                              ▼
                     bot DO (controller lease, audit)
                              │  TCP (container port connect, public beta)
                              ▼
               container: x11vnc :5900 (control) or :5901 (view-only), localhost only
```

- The DO chooses **5900 or 5901 per connection** from the lease, so view-only is enforced server-side, not by a client flag.
- noVNC's web client is served by Naelao's own frontend (pinned build), not from inside the container. The container's `websockify` is not exposed.
- The DO closes the socket immediately when the grant ends, the lease changes, or the computer stops. Target: socket closed within 5 s of revocation (Gate D3).
- **Gate D0 spike:** confirm a DO can bridge a browser WebSocket to the container's VNC port (raw TCP `connect()` via `getTcpPort` is public beta; WebSocket upgrade through `getTcpPort().fetch` is undocumented). Fallback: run `websockify` inside the container on localhost and proxy the WebSocket upgrade through `getTcpPort(6080).fetch`.
- **Clipboard off by default** in both directions (exfiltration risk). Opt-in per takeover, text only, logged.
- **File transfer** never goes through VNC; use the workspace (R2) upload/download, which keeps the checked handoff.
- **Mobile:** view, "Take control" for simple taps and typing, "Give back". A full desktop on a phone is best effort.

### 9.5 CLI takeover (terminal)

Same lease and gating. A web terminal (xterm.js in the panel) connects over WSS → Worker → bot DO → a PTY the supervisor opens as UID 10001. Commands typed by a person are journaled as `human_exec` entries (command text only, not output) so the AI can be told what changed.

### 9.6 Privacy rules during takeover

- No screenshots are sent to the model while a person controls the computer.
- The person is told, before taking control, that the AI will see the screen when control returns and can use any login they leave in the computer.
- Password fields typed by a person are not recoverable by the AI from journals (none are recorded), but anything left visible on screen is. The give-back prompt reminds them to close sensitive windows.
- Optional session recording is **off by default**. If on, frames are stored under the existing `.perception/<tenant>/<space>/<run>/<session>/` prefix and erased with it.

---

## 10. AI computer use

### 10.1 Model tool

- Use Claude's **`computer_toolset_20260801`** (GA, no beta header). On the Claude API and Google Cloud, Claude Opus 5.5 and Claude Sonnet 5.5 accept only this form; the older `computer_20251124` returns a 400 there.
- The toolset is one `tools` entry with no `name` and no display size. Claude calls member tools (`screenshot`, `left_click`, `type`, `zoom`, …), often several per turn. Return one `tool_result` per call, each echoing `"toolset_name": "computer"`. Use `configs` to disable members the job doesn't allow.
- Coordinates are in the pixel space of the screenshots Naelao returns. Screenshots must already fit the model's image limits (the toolset rejects, not resizes, oversized images). Either set the display to a size within limits or resize before returning and scale coordinates back.

### 10.2 Mapping onto the existing harness

The repo already exposes `computer-use.action` and `computer-use.screenshot` through Tier-6 `codeRunner` (`prebuilt/computer-use.ts`) and xdotool routes in `container/server.mjs` (`/display/capture`, `/display/mouse`, `/display/type`). Extend, don't replace:

| Toolset member family | Harness route (new or existing) |
|---|---|
| `screenshot`, `zoom` | `/display/capture` (+ crop for zoom), resized to model limits |
| clicks, double/triple click, drag, mouse move, scroll | `/display/mouse` (extend: buttons, scroll, drag paths) |
| `type`, key presses and combos | `/display/type`, `/display/key` |
| wait | DO-side sleep, bounded |

Every action goes through an **action journal** (claim → execute → commit, same semantics as `BrowserActionJournal`): duplicates return the stored result; an uncommitted claim after a crash → `computer_action_reconciliation_required`, never a blind replay.

### 10.3 Prefer structure over pixels

Computer use is the most expensive and least reliable rung. Inside R4:

1. If the target is a web page, drive the desktop's Chromium through the **browser daemon** (CDP over pipe, exposed to the DO through the harness), using the same observe/act contract as R2.
2. If it's a CLI-capable task, use the CLI.
3. Use pixel computer use only for native GUI apps or when 1–2 fail.

### 10.4 Safety

- Screen content is untrusted input (prompt injection). The network policy (§8) is the real guard: a hijacked agent still can't reach unlisted hosts.
- Effects that need approval under the master spec (send, pay, delete, publish, submit forms with personal data) need the same approval in R4. The job declares expected effects up front; the AI must request approval before the final click of such a flow.
- Action limits per run (proposed: 200 actions, 30 min of continuous control) with an honest stop.
- The AI can't start a takeover viewer, change policy, open intercepts or read vault bundles directly.

---

## 11. Capacity and concurrency for many bots

### 11.1 Limits that apply

| Layer | Limit | Source |
|---|---|---|
| Cloudflare account | 15,000 vCPU, 60 TiB RAM, 300 TB disk concurrent (raisable) | limits page |
| Cloudflare instance | ≤ 4 vCPU, 12 GiB, 20 GB | limits page |
| Egress intercepts | 128 entries per container | container API |
| Naelao global (today) | 5 instances, hard max 100 | `wrangler.toml`, `DynamicSandboxDO.ts:505-506` |
| Naelao plan (today) | 1 / 3 / 10 / 25 per tenant | `entitlements/src/index.ts:239-242` |
| Admission (today) | one global capacity DO | `DynamicSandboxDO.ts:486` |

### 11.2 Changes

1. **Count resources, not instances.** Replace `DYNAMIC_CONTAINER_MAX_INSTANCES` with a global budget in vCPU and GiB, set to about 80% of the account limit and stored in config, so standard-1 CLI computers and standard-3 desktops share capacity fairly.
2. **Shard admission.** A global **budget DO** grants blocks of capacity (for example 64 vCPU / 512 GiB) to per-tenant **admission DOs**. Containers lease from their tenant's DO; tenant DOs return unused blocks. No single object sees every start.
3. **Plan caps stay per tenant** but separate CLI and desktop: for example, Pro = 10 awake computers, of which up to 3 in desktop mode. Takeover sessions count against desktop slots.
4. **Fair queue with priority:** person takeover > AI interactive run > AI background job. Show queue position and estimated wait.
5. **Request an account limit raise** before general availability, sized from the §15 benchmark and expected peak awake computers.
6. **Fast sleep is the main capacity lever.** With 60 s CLI and 5 min desktop idle windows, awake computers ≈ active work, not registered bots.

### 11.3 Example

1,000 project bots, 10% busy at peak, 70% of those in CLI (standard-1) and 30% in desktop (standard-3): 70 × ½ + 30 × 2 = **95 vCPU, 520 GiB**. That is under 1% of the default account limit. Naelao's own caps (today 5, max 100) are the real constraint.

---

## 12. Cost and metering

| Item | Rate (Workers Paid, after included usage) |
|---|---|
| CPU | $0.000020 per vCPU-second, **active CPU only** |
| Memory | $0.0000025 per GiB-second, while running |
| Disk | $0.00000007 per GB-second, while running |
| Egress | $0.025/GB (NA/EU) after 1 TB/month |
| Snapshots | free during beta; GA price unannounced |

Approximate awake cost at 25% average CPU: standard-1 CLI ≈ $0.05/h; standard-2 ≈ $0.075/h; standard-3 desktop ≈ $0.11/h; standard-4 ≈ $0.19/h. A desktop left awake 24/7 costs ≈ $80/month at standard-3, which is why desktop idle windows and takeover caps matter.

- Keep the existing conservative allocation tariff (`dynamicCreditsPerHour`: full CPU + provisioned RAM/disk + 15%) for **reservations**. Settle on measured usage into the micro-USD wallet journal as `infra_credits` (W1 D10.M6.1.h–j).
- Reserve: (size × max expected duration) before start; extend reservations in steps for takeovers.
- Per-plan monthly awake-hour budgets by mode; warn at 80%, stop at 100% (§5.4).
- Show the live cost and time remaining in the computer panel.

---

## 13. UI: the computer panel

One component in the run canvas (consistent with the queued "Live Plan" proposal: on-demand components, not new tabs).

- **Status:** Off / Starting / On (CLI) / On (Desktop) / Paused for you / Restarting, with the reason ("started for job X").
- **Controls:** Turn on (CLI / Desktop), Turn off, Take control, Give back to AI, Pause AI, Keep on for 30 min.
- **Live view:** desktop (noVNC) or terminal; view-only unless you hold control.
- **Requests:** "The AI needs your help: sign in to example.com" with Take control.
- **Saved logins:** list of website and CLI logins this bot holds, with remove.
- **Cost:** this session's time and cost; monthly usage against the plan.
- **Mobile:** status, requests, view, simple control, give back.

---

## 14. Implementation plan

Ordered work packages. Each ends with tests; none deploys without its gate.

| # | Package | Main files | Depends on |
|---|---|---|---|
| W1 | `executionRungFor` selector + matrix tests | `packages/agent-sdk/src/browser-runtime.ts` | — |
| W2 | Split images: `naelao-cli` / `naelao-desktop`; display behind supervisor; `novnc`, Chromium, keyring, dbus; VNC localhost + view-only port | `workers/agents/Dockerfile.sandbox`, `container/start.sh`, `container/process-supervisor.mjs` | — |
| W3 | Policy Worker + `"*"` HTTPS intercept with SSRF, authorized origins, air-gap and injection | `SandboxRuntimeBase.ts` (egress profile), new `policy-egress.ts` | — |
| W4 | Lifecycle state machine and mode switching in the bot DO | `DynamicSandboxDO.ts`, `SandboxRuntimeBase.ts` | W2 |
| W5 | Credential vault + tool registry; scrub before snapshot | new `CredentialVaultDO.ts`, `container/` harvest/restore routes | W3, W4 |
| W6 | Desktop browser daemon (CDP over pipe) + website vault inject/harvest | new `container/browser-daemon.mjs`, `website-profile.ts` reuse | W2, W5 |
| W7 | Controller lease, takeover grants, VNC bridge (Gate D0 spike first), web terminal | `DynamicSandboxDO.ts`, new Worker routes, frontend panel | W4 |
| W8 | Computer-use toolset adapter + action journal; extend harness display routes | `prebuilt/computer-use.ts`, `container/server.mjs` | W2, W7 |
| W9 | Sharded admission (budget DO + tenant DOs), resource-based caps, fair queue | `ConcurrencyDO`, `DynamicSandboxDO.ts`, `entitlements` | — |
| W10 | Metering, reservations, plan budgets, panel cost display | billing worker, `DynamicSandboxDO.ts` meter | W4 |
| W11 | Computer panel UI (desktop + mobile) | shell app | W7, W10 |

---

## 15. Gates and tests

| Gate | Proves |
|---|---|
| **D0 (spike)** | DO ↔ container VNC bridge works for view and control; desktop image cold start and snapshot-restore p50/p95; peak memory with Chromium + one GUI app at standard-2 and standard-3 |
| **C1 isolation** | Two bots' computers can't reach each other's files, display, browser or network; the guest user can't reach VNC ports, the supervisor, vault bundles or the intercept CA key |
| **C2 capacity** | 50 competing starts across 5 tenants never exceed tenant or global budgets; cancel releases capacity within one alarm interval; a crashed container's lease expires and is fenced; budget DO restart loses no capacity |
| **C3 egress** | As §8, in CLI and desktop modes |
| **D1 lifecycle** | Idle stop at each window; SIGTERM checkpoint completes; mode switch with and without resize; restart restores files, CLI logins and website logins; nothing credential-like exists in any snapshot (inspect a restored snapshot) |
| **D2 CLI ↔ desktop auth** | `gh auth login` in CLI mode is usable from the desktop terminal and survives stop/start via the vault; a keyring-backed tool works in both modes; revocation removes it on next start |
| **D3 control** | Person preempts AI mid-action without duplicate effects; AI action during person control is refused; view-only viewer can't send input; socket closes within 5 s of revocation; give-back note reaches the AI and forces a fresh screenshot |
| **D4 computer use** | Fixture GUI tasks (fill a local form app, rename files in a file manager, export from a desktop app) succeed ≥ 80% on Claude Opus 5.5 with `computer_toolset_20260801`; duplicate tool call IDs don't repeat actions; an approval-gated click waits for approval |
| **D5 cost** | Measured cost per successful job per rung; awake-hours match billing within 2%; budget stop fires at 100% |

**Benchmark** (publish in the quality component doc): the same job set on R1, R2, R3 and R4 at 1/10/100 concurrent bots. Record success rate, steps, p95 start, queue and completion times, denial rate, peak memory, and cost per successful job.

---

## 16. Risks and open questions

| Risk | Mitigation |
|---|---|
| Snapshots are beta, can't be deleted, have no GA price | Accelerator only; scrubbed of credentials; off for desktop by default; re-check at GA |
| VNC bridge depends on a beta TCP feature | Gate D0 with the `websockify`-over-fetch fallback |
| One Cloudflare outage takes down every rung | Naelao itself runs on Cloudflare; Agent37 tier remains for customers who need independence |
| Desktop cost if left on | Short idle windows, takeover cap, plan budgets, visible cost |
| Computer use is slow and error-prone | Lowest-rung selection; structure before pixels; action limits; journal |
| People leave secrets on screen before handing back | Warnings, give-back reminder, no recording by default |

**Open questions for the owner**
1. Is desktop mode a paid-plan feature only (proposed: growth and above)?
2. Takeover cap of 60 min and desktop idle of 5 min: acceptable defaults?
3. Should member-private desktops be in this phase or later?
4. Which CLIs go in the first credential registry (proposed: `gh`, `git` over HTTPS, `npm`, `pip`, `gcloud`, `aws`, `wrangler`)?

**Open questions for Cloudflare**
- Snapshot GA pricing, deletion API and size limit; WebSocket support through `getTcpPort().fetch`; limit-raise process and lead time for our expected peak.

---

## Sources

Repo (`6a4d2250`): `workers/agents/wrangler.toml`, `workers/agents/Dockerfile.sandbox`, `workers/agents/container/{start.sh,server.mjs,process-supervisor.mjs,private-state-path.mjs}`, `workers/agents/src/do/{DynamicSandboxDO.ts,SandboxRuntimeBase.ts}`, `workers/agents/src/script-engine/{dynamic-containers.ts,prebuilt/computer-use.ts}`, `workers/agents/src/workspace/private-state-backup.ts`, `packages/entitlements/src/index.ts`, `packages/agent-sdk/src/browser-runtime.ts`, `packages/sandboxes-core/src/space-computer.ts`, `workers/browser/src/*`.

Web:
- [Cloudflare Containers limits](https://developers.cloudflare.com/containers/platform-details/limits/)
- [Cloudflare Containers pricing](https://developers.cloudflare.com/containers/pricing/)
- [Durable Object Container API](https://developers.cloudflare.com/containers/api/durable-object-container/)
- [Container snapshots](https://developers.cloudflare.com/containers/guides/snapshots/)
- [Handle outbound traffic](https://developers.cloudflare.com/containers/configuration/outbound-traffic/)
- [Containers changelog](https://developers.cloudflare.com/changelog/product/containers/)
- [Cloudflare Containers, rebuilt to scale agent sandboxes (2026-09-30)](https://blog.cloudflare.com/faster-agent-sandboxes/)
- [Browser Run pricing](https://developers.cloudflare.com/browser-run/pricing/) · [limits](https://developers.cloudflare.com/browser-run/limits/) · [Kitesurf](https://developers.cloudflare.com/browser-run/kitesurf/)
- Claude computer use tool documentation (`computer_toolset_20260801`), platform.claude.com
