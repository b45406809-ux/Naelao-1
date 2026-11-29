# Dynamic Cloudflare execution

The pending MarketplaceSidecarDO implementation was saved outside Git at
`/workspace/naelao-container-policy-before-dynamic.patch` and reverted before this implementation.

`DynamicSandboxDO` is the **only** Container application (`scheduling_policy = "durable_object"`).
Owner decision 2026-11-29 removed ToolSandboxDO, DocumentSandboxDO and MediaSandboxDO (classes,
bindings, container entries, Dockerfiles). The owner confirmed no live runtimes existed in them,
so the wrangler migration `v18-retire-tool-document-media-sandboxes` deletes those classes with no
drain. The shared harness protocol (authenticated execution, canonical R2 workspace hydration and
fenced publication, cancellation, bounded steps, billing) lives in the internal
`SandboxRuntimeBase`, which is not bound, exported or migrated. There is no rollout flag: a bound
`DYNAMIC_SANDBOX` namespace is the runtime. This is one reusable application selecting images, not
one DO class per extension. See [sandbox-consolidation](research/sandbox-consolidation.md).

The base image (`workers/agents/Dockerfile.sandbox`) includes node, python, ffmpeg and poppler,
so video audio/frame extraction and scanned-PDF rendering run on the Project runtime with no
install step. The base profile declares `media.audio_extract`, `media.frame_extract` and
`document.pdf_render`. LibreOffice is not preinstalled; an operator may pin a larger image profile.

## Resource selection and subscriptions

Image registry CPU and RAM fields express minimum requirements. They are rounded to the smallest
supported named type; the catalogue exposes the actual rounded envelope in the installation
manifest. The runtime rereads the authoritative subscription and the registry before execution.
The planner supplies capabilities and the host resolves active installation grants; model text
cannot choose an image, size, or subscription tier.

| Plan | Maximum instance | Concurrent allocations per tenant |
| --- | --- | --- |
| free | standard-1 | 1 |
| growth | standard-2 | 3 |
| business | standard-3 | 10 |
| enterprise | standard-4 | 25 |

The initial platform concurrency ceiling is 5, configurable through
`DYNAMIC_CONTAINER_MAX_INSTANCES` (1–100). Capacity is leased through the existing ConcurrencyDO,
with separate global and tenant slots. Acquisition is idempotent, partial failures release slots,
and leases expire one minute after the maximum six-minute allocation. An alarm stops expired
allocations and reconciles billing after eviction. Running resources are destroyed before slots
are released. Billing service holds still enforce plan/project/installation budgets.

`lite` is used when approved requirements fit 1/16 vCPU and 256 MiB. Other jobs select standard-1
through standard-4. `basic` is not accepted by the dynamic API. Custom types require at least one
vCPU, so this implementation uses named types. The base image includes GUI dependencies;
`DYNAMIC_CONTAINER_BASE_PROFILE` defaults to standard-1 until a staging measurement establishes
that a smaller allocation is sufficient. Do not assume lite is suitable for arbitrary tools.

Each dynamic reservation stores a credits/hour tariff based on full active CPU, provisioned RAM
and disk at the October 2026 Cloudflare rates, plus 15%. Reservation and settlement use that same
stored tariff. This is a conservative allocation charge, not measured provider CPU usage.
Warm time and startup time count as allocation
time; the six-minute hold covers startup, executions and short warm windows.

## Image publishing and migration

1. Build and review an image implementing the Naelao harness. Push it to Cloudflare's managed
   registry and obtain its immutable digest. Review provenance and dependencies before approval.
2. Create a registry JSON array using the format in runtime-discovery-and-installation.md. Set
   `binding` to `DYNAMIC_SANDBOX` and `schedulingPolicy` to `durable_object` for every image. The
   parser rejects the retired `TOOL_SANDBOX`, `DOCUMENT_SANDBOX` and `MEDIA_SANDBOX` bindings and
   the `default` policy.
   A reviewed, owner-selectable Project image may also declare
   `projectRuntime: { "id": "media-documents", "capabilities": ["media.audio_extract", "media.frame_extract", "document.pdf_render"] }`.
   Declare only capabilities verified from that exact pinned image. This metadata makes a profile
   eligible for host selection; it does not itself select the profile or migrate a specialist
   caller.
3. Run `node infra/scripts/prepare-dynamic-containers.mjs reviewed-registry.json staging`.
   The script updates staging's image map and registry variable together. It preserves rollout
   flags and all other environments. Review its diff before deployment. The limit is 99 reviewed
   images plus the base image, within Cloudflare's 100-image map limit. All tenants share this
   operator-approved catalogue; this is not unlimited self-service image hosting.
4. Run `pnpm exec wrangler deploy --dry-run --env=staging --config=workers/agents/wrangler.toml`.
   Deploy using the configured Cloudflare account after validating the reviewed image digests.
5. Never copy a live writable rootfs between tenants. Images include their tools; R2 stores
   durable user workspace files.
6. Deploy (separate authorization). The base workspace and all installations use DYNAMIC_SANDBOX.
   Discovery checks the current deployed map; images absent from it are not installable, even if
   a registry entry claims availability.
7. Complete the live checklist below, then prepare production's registry independently and repeat.
   Rollback is a redeploy of the previous Worker version. The `v18` class deletion is not
   reversible for the deleted classes, which held no live runtimes.

## Optional filesystem checkpoints

`DYNAMIC_CONTAINER_SNAPSHOTS_ENABLED` defaults to false. When enabled, the provider snapshot API
captures the filesystem after successful quiescent execution at idle. It does not restore RAM,
running processes, external sessions, or already-performed external actions. Canonical R2 workspace
hydration/publication remains authoritative.

Snapshot metadata stays in its owning DO and includes an image/profile/owner/egress fingerprint.
Restoration requires the exact fingerprint and an age below 29 days; removed images and changed
network policies cannot restore old checkpoints. A restore is attempted once, then a failed attempt
retries from the approved image on the next invocation. Provider inspect returns an empty image for
restored filesystems, so Naelao verifies its provider-owned image/owner labels as well as the saved
restore decision. Snapshots are never accepted from guest input. Failure, cancellation, observed suspension,
and policy changes discard the saved checkpoint. Snapshot capture has a five-second bound and
failure falls back to R2 hydration. Idle capture never prevents destroying the container.

## Verification and rollout gate

Local tests cover resource selection, subscription ceilings, warm reuse, a 24-way concurrent start
storm, lease cleanup after DO recreation, persisted tariff settlement, snapshot ownership, image
verification and catalogue gating. Deployment-tool tests exercise deterministic/idempotent image
map generation and mutable/foreign/oversized registry rejection. These use mocked provider bindings;
they do not establish live Cloudflare startup latency, CPU performance or actual invoice amounts.

Live staging checks still required before enabling production:

- [ ] Deploy the new application and approved real image digests; verify actual image and size.
- [ ] Exercise the preinstalled ffmpeg and pdftoppm paths (video audio, frames, scanned-PDF OCR) on a Project runtime, and any operator-pinned LibreOffice profile.
- [ ] Measure cold/warm p50/p95/p99, including snapshot save/restore time and failure behavior.
- [ ] Run concurrent jobs, cancel during startup/execution, evict the DO, and verify all leases release.
- [ ] Verify air-gap changes, tenant suspension, removed image pins and cross-project isolation.
- [ ] Compare ledger reservations/settlements with provider allocation time and account billing.
- [ ] Enable snapshots in staging only, then verify image changes, egress changes and stale snapshots.

No live deployment is performed merely by preparing this code. Snapshot and private-state backup flags remain false.
