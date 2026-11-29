# Sandbox consolidation: DynamicSandboxDO is the only container

Status: owner decision of 2026-11-29. Keep **only `DynamicSandboxDO`** as the per-Project container.
Remove `ToolSandboxDO`, `DocumentSandboxDO` and `MediaSandboxDO` (classes, bindings, `[[containers]]`
entries, Dockerfiles, tests). The owner confirmed that no live old system holds runtimes in those
classes, so no legacy erasure inventory or drain is kept for them. This refines the
[Tier 6 plan](single-project-tier-6-runtime-plan.md) (SPR04 retirement is now a hard delete).

Baseline inspected: `origin/Mcbt5s-Backup-2` at `a47123fe`. Everything below is source evidence; nothing
was deployed or measured live.

## 1. The structural fact that shapes the work

`DynamicSandboxDO extends ToolSandboxDO` (`workers/agents/src/do/DynamicSandboxDO.ts`). `ToolSandboxDO`
(2303 lines) holds the whole harness protocol, authentication, R2/WorkspaceCoordinator workspace
persistence, artifact transfers, erasure, metering and idle handling. `DynamicSandboxDO` (716 lines)
only overrides hooks. `DocumentSandboxDO` and `MediaSandboxDO` are one-line subclasses that change
only `workspaceRuntimeKind()`. So Dynamic is a strict **superset** of the other three at the code level.
The differences are in deployment (image, instance sizing, scheduling policy) and in the hook
overrides. Consequently "porting" is mostly (a) the image contents and (b) deleting the
non-dynamic branches, not copying handlers.

## 2. Capability diff, ToolSandboxDO vs DynamicSandboxDO

| Area | ToolSandboxDO (legacy, `TOOL_SANDBOX`) | DynamicSandboxDO (`DYNAMIC_SANDBOX`) | Gap to port |
| --- | --- | --- | --- |
| Image | `Dockerfile.toolsandbox`: node:22-slim, python3, pip, util-linux, xvfb, fluxbox, xdotool, imagemagick, x11vnc, websockify; harness `/app/*.mjs`. No ffmpeg, no poppler. | Same Dockerfile is the `base` image (`containers.images.base`). Plus up to 99 operator-pinned Cloudflare registry images (`approved_N`). Base declares **no** project capabilities, so media/PDF need a pinned profile. | Preinstall `ffmpeg` and `poppler-utils` in the single image, declare the three capabilities on `base`. |
| Container start | `container.start({enableInternet:false})`, fixed `instance_type=basic`, `max_instances=5`, static application. | `scheduling_policy=durable_object`, per-Project size profile (`lite`, `standard-1..4`), per-image `start({image,instance,labels})`, image digest verification, owner/image fingerprint. | none (superset) |
| Routes / ops | `/exec`, `/shell`, `/build`, `/prewarm`, `/computer/action`, `/computer/screenshot`, `/workspace/{read,write,list,delete,state-sync,rehydrate,...}`, `/lifecycle`, `/session/state`, `/output`, `/cancel`, `/pdf/render`, `/media/extract-audio`, `/media/extract-video-frames`, `/_internal/artifact-transfer*`, `/_internal/workspace/erase`. | All of the above (inherited) plus `/_internal/private-state`, `/_internal/profile`, `/_internal/images`. | none |
| Workspace persistence | R2 hydration/publication under `sandboxWorkspacePrefix`, WorkspaceCoordinatorDO checked publication, branch-scoped (`workspaceBranch`), replay of pending publications. | Inherited unchanged. | none |
| Snapshots / restore | None. | Container snapshot on idle stop (`DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED`), fingerprint, TTL, retention receipts in D1, restore error reporting, `reset` control. | none |
| Branching / race scopes | `workspaceBranch` identity check, one writer per branch. | Inherited, plus Project-main single-writer (`acquireProjectMainWriter`) and `isProjectMainRuntimeScope`. Legacy kind skipped the Project-main logic. | none |
| Project-main runtime | Not applicable: kind `tool_sandbox` returns early (`workspaceRuntimeKind() !== "dynamic_sandbox"`). | Generation reservation/activation (`workspace_runtime_generation`), replacement flow (stop, fence, reallocate), image/size profile preference (`project_main_runtime_profiles`). | none |
| Capability admission | `validateAllocationRequest` rejects any `requiredCapabilities` for Projects (`assertProjectRuntimeCapabilities(required, [], [])`) because the legacy base image lacks the tools. | Resolves the Project image profile and checks capabilities, required image for extensions. | Base profile must advertise the capabilities its image now contains. |
| Transfers / receipts | `/_internal/artifact-transfer`, transfer list, outcome receipts (sidecar). | Inherited. | none |
| Erasure | `/_internal/workspace/erase`, `blockErasedProject`, runtime registry row `runtime_kind='tool_sandbox'`. | Same plus snapshot pointer purge and `dynamic_snapshot_erasure_status`, registry kind `dynamic_sandbox`. | none. Registry kinds `tool_sandbox`, `document_sandbox`, `media_sandbox` are dropped from the cleanup inventory (owner decision). The D1 CHECK constraint (migration 0187) is left as is: it only permits values, and altering it is not needed. |
| Prewarm | `/prewarm` starts the static container. | `/prewarm` runs `prepareAllocation` (plan, image, capacity) first. | none |
| Limits | `max_instances = 5`, `basic`. | `DYNAMIC_CONTAINER_MAX_INSTANCES` (default 5, max 100) enforced through ConcurrencyDO compute admission plus per-plan concurrency (`dynamicPlanLimits`). | none |
| Billing admission | None (no reservation, no credits). | `allocationCreditsPerHour`, capacity reservation/release/cancel, meter (`ensureMeter`/`settleMeter`). | none |
| Rollout flag | Selected when `DYNAMIC_CONTAINERS_ENABLED != "true"` (the repository default `"false"`). | Required `DYNAMIC_CONTAINERS_ENABLED="true"`; `prepareAllocation` and `resolveProjectMainImage` throw `dynamic_containers_disabled` otherwise. | Remove the flag: bound `DYNAMIC_SANDBOX` means enabled. |
| Non-Project scope | Run-scoped sandbox for assistant sessions when the flag was off. | Run-scoped via `owner` digest including `runId`, base profile `DYNAMIC_CONTAINER_BASE_PROFILE`. | none |

Nothing in ToolSandboxDO's handler set is missing from Dynamic. The only functional gaps are the
image contents and the capability declaration.

## 3. What DocumentSandboxDO and MediaSandboxDO did

| Class | Binding | Image | Purpose |
| --- | --- | --- | --- |
| `DocumentSandboxDO` | `DOCUMENT_SANDBOX` | `Dockerfile.documents`: node:22-slim, `poppler-utils`, `libreoffice-core/writer/calc/impress`, `fonts-dejavu-core`, harness (no python, no xvfb) | `pdftoppm` to render scanned PDF pages for OCR; the fixed binding for the `libreoffice` marketplace profile (bounded document conversion for installed extensions). `max_instances=3`, `standard-1`. |
| `MediaSandboxDO` | `MEDIA_SANDBOX` | `Dockerfile.media`: node:22-slim, `ffmpeg`, harness | `ffmpeg` audio extraction from video and sampled frame extraction; the fixed binding for the `ffmpeg` marketplace profile. `max_instances=3`, `standard-1`. |

At the baseline the first-party callers had **already** moved to the Project main runtime (SPR03). The
specialist classes only remained for historical erasure and for the `ffmpeg`/`libreoffice`
marketplace profiles. `validateAllocationRequest` already throws `project_runtime_specialist_retired` for
any Project scope on them. The harness (`container/server.mjs`) implements `/pdf/render`
(`/usr/bin/pdftoppm`, first page..last page, 2048px PNG) and `/media/extract-*` (`/usr/bin/ffmpeg`) and ships in
the single image, so it only needs the binaries.

## 4. Every caller of the removed names (baseline)

| Name | Where | Disposition |
| --- | --- | --- |
| `TOOL_SANDBOX` selection | `index.ts` (video audio extract, video frames, scanned-PDF render, `managedEnvironmentsUnavailable`), `NaelaoAgentDO.ts` (`dynamicSandboxNamespace`, inventory, extension resolver), `script-engine/dynamic-containers.ts` | Always `DYNAMIC_SANDBOX`. Error `*_runtime_unavailable` when the binding is absent. |
| `TOOL_SANDBOX` as registry binding value | `container-policy.ts`, `container-catalogue.ts`, `DynamicSandboxDO.ts`, `NaelaoAgentDO.ts`, `index.ts` (profile approval), `infra/scripts/prepare-dynamic-containers.mjs` | The only binding value is `DYNAMIC_SANDBOX`. |
| `DOCUMENT_SANDBOX`, `MEDIA_SANDBOX` | `index.ts` (env types, `/container-images`), `NaelaoAgentDO.ts` (inventory), `container-catalogue.ts` (ffmpeg/libreoffice profiles), `container-policy.ts`, `workspace-project-cleanup.ts` | Removed. |
| Class imports | `index.ts` (exports), `workspace-runtime-smoke/worker.ts`, `DynamicSandboxDO.ts`, tests (`tests/plan/14-containers`, `tests/unit/container-per-project`, `reconciliation-b2`, `specialized-workspaces`, `ToolSandboxDO.test`, `DynamicSandboxDO.test`) | Base class becomes the internal, un-bound `SandboxRuntimeBase`. |
| Config | `workers/agents/wrangler.toml` (3 env sections), `workspace-runtime-smoke/wrangler.toml`, `infra/environment/resource-map.json`, `.github/workflows/{deploy-staging,naelao-capacity}.yml`, `scripts/stage-agent-container-deps.mjs` (comment/inputs), runbooks | Updated in the removal slice. |
| Direct media / PDF routes | `index.ts` video audio route, video frame route, email attachment PDF OCR route | Already Project-scoped. Keep: Project required (`video_audio_project_required`, `scanned_pdf_project_required`). No Project means an explicit error, per the Tier 6 plan. |

## 5. Decisions

1. **Merge strategy.** `ToolSandboxDO.ts` is renamed to `SandboxRuntimeBase.ts` and its class becomes an abstract
   internal base. It is not exported from the Worker entry, has no binding, no migration entry and no
   container entry, so it is not a Durable Object class anywhere. `DynamicSandboxDO` is the only concrete
   class. A full textual merge of the ~3000 lines was rejected as a large, test-breaking change with no
   behavioral gain. The legacy `tool_sandbox` start path, `container_dynamic_policy_required` branch and
   `project_runtime_specialist_retired` branch are deleted as dead code.
2. **Single image.** `Dockerfile.toolsandbox` becomes `Dockerfile.sandbox` and gains `ffmpeg` and `poppler-utils`
   so media extraction and PDF render need no install time. The base profile declares
   `media.audio_extract`, `media.frame_extract`, `document.pdf_render`. Operator-pinned Cloudflare registry
   images remain possible for heavier profiles.
3. **Not preinstalled: LibreOffice.** It is hundreds of MB and no first-party caller uses it. It remains
   available only as an operator-pinned Dynamic marketplace image. The `libreoffice` and `ffmpeg`
   marketplace profiles that depended on fixed `DOCUMENT_SANDBOX`/`MEDIA_SANDBOX` bindings are removed
   (ffmpeg is now in the base image).
4. **No flag.** `DYNAMIC_CONTAINERS_ENABLED` is removed from code, Wrangler vars and the resource map. The
   runtime is available when `DYNAMIC_SANDBOX` is bound. Snapshot restore keeps its own flag
   (`DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED`). Deployment is still separate authorization.
5. **Migrations.** Each env that declared the classes gets one appended tag
   `v18-retire-tool-document-media-sandboxes` with `deleted_classes = ["ToolSandboxDO", "DocumentSandboxDO", "MediaSandboxDO"]`.
   Existing tags stay intact.
