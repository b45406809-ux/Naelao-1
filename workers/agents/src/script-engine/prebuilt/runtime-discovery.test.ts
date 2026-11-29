import { describe, expect, it, vi } from "vitest";
import { deployedContainerCatalogue, deployedProjectRuntimeImages } from "../container-catalogue.js";
import { runtimeDiscovery } from "./runtime-discovery.js";

const pin = (hex: string) => ({
  image: `registry.cloudflare.com/${"1".repeat(32)}/sandbox/extra@sha256:${hex.repeat(64)}`,
  binding: "DYNAMIC_SANDBOX", memoryMb: 4096, cpuCores: 0.5, schedulingPolicy: "durable_object", networkPolicy: "none",
});

describe("runtime discovery and deployment approval", () => {
  it("has no fixed ffmpeg or libreoffice binding: ffmpeg ships in the base image and retired bindings are rejected", () => {
    const catalogue = deployedContainerCatalogue(JSON.stringify([pin("a")]), ["DYNAMIC_SANDBOX"], [pin("a").image]);
    expect(catalogue.find(item => item.id === "ffmpeg")?.available).toBe(false);
    expect(catalogue.find(item => item.id === "libreoffice")).toBeUndefined();
    expect(catalogue.find(item => item.id === "postgres-16")?.available).toBe(false);
    for (const binding of ["MEDIA_SANDBOX", "DOCUMENT_SANDBOX", "TOOL_SANDBOX"])
      expect(() => deployedContainerCatalogue(JSON.stringify([{ ...pin("a"), binding }]), [binding])).toThrow("container_registry_invalid");
    expect(() => deployedContainerCatalogue(JSON.stringify([{ ...pin("a"), schedulingPolicy: "default" }]), ["DYNAMIC_SANDBOX"])).toThrow("container_registry_invalid");
  });

  it("exposes custom FDE marketplace cards only as deployment-pinned DYNAMIC_SANDBOX images", () => {
    const custom = { image: `registry.cloudflare.com/${"1".repeat(32)}/fde/pdf@sha256:${"c".repeat(64)}`, binding: "DYNAMIC_SANDBOX",
      memoryMb: 4096, cpuCores: 0.5, schedulingPolicy: "durable_object", networkPolicy: "none",
      marketplace: { id: "pdf-processor", name: "PDF Processor", description: "Bounded PDF utility tools.", category: "compute", exportedBinaries: ["pdf-inspect"] } };
    const catalogue = deployedContainerCatalogue(JSON.stringify([custom]), ["DYNAMIC_SANDBOX"], [custom.image]);
    expect(deployedContainerCatalogue(JSON.stringify([custom]), ["DYNAMIC_SANDBOX"]).find(item => item.id === "pdf-processor")).toBeUndefined();
    expect(catalogue.find(item => item.id === "pdf-processor")).toMatchObject({ available: true,
      image: custom.image, exported_binaries: ["pdf-inspect"], install_manifest: { containers: [{ resources: { timeoutSeconds: 60 }, networkPolicy: "none" }] } });
    expect(deployedContainerCatalogue(JSON.stringify([custom]), []).find(item => item.id === "pdf-processor")).toBeUndefined();
    expect(() => deployedContainerCatalogue(JSON.stringify([{ ...custom, marketplace: { ...custom.marketplace, id: "../unsafe" } }]), ["DYNAMIC_SANDBOX"]))
      .toThrow("container_marketplace_entry_invalid");
  });

  it("marks only deployed dynamic native-capable Project images in discovery metadata", () => {
    const native = { image: `registry.cloudflare.com/${"1".repeat(32)}/fde/native@sha256:${"d".repeat(64)}`, binding: "DYNAMIC_SANDBOX",
      memoryMb: 4096, cpuCores: 0.5, schedulingPolicy: "durable_object", networkPolicy: "none",
      projectRuntime: { id: "native-tools", capabilities: ["extension.native_execute"] },
      marketplace: { id: "native-tools-market", name: "Native tools", description: "Project native tools.", category: "compute", exportedBinaries: ["native-tool"] } };
    const catalogue = deployedContainerCatalogue(JSON.stringify([native]), ["DYNAMIC_SANDBOX"], [native.image]);
    expect(catalogue.find(item => item.id === "native-tools-market")).toMatchObject({ available: true,
      project_runtime_capabilities: ["extension.native_execute"] });
    expect(deployedProjectRuntimeImages(JSON.stringify([native]), ["DYNAMIC_SANDBOX"], [native.image])).toEqual([
      { image: native.image, capabilities: ["extension.native_execute"] },
    ]);
    expect(deployedProjectRuntimeImages(JSON.stringify([native]), ["DYNAMIC_SANDBOX"], [])).toEqual([]);
    expect(deployedProjectRuntimeImages(JSON.stringify([pin("a")]), ["DYNAMIC_SANDBOX"], [pin("a").image])).toEqual([]);
  });

  it("does not propose an installable runtime for a pin without a marketplace card", async () => {
    const fetch = vi.fn();
    const ctx = { env: { tenantId: "tenant", spaceId: "space", projectId: "project",
      containerRuntimeInventory: async () => ({ installed: [], catalogue: deployedContainerCatalogue(JSON.stringify([pin("a")]), ["DYNAMIC_SANDBOX"], [pin("a").image]) }),
      fastDecision: { choice: fetch } }, run: async () => undefined } as never;
    const result = await runtimeDiscovery.operations["runtime.find"]({ binary: "ffmpeg" }, ctx) as Record<string, unknown>;
    expect(result).toMatchObject({ status: "runtime_not_found", binary: "ffmpeg", candidates: [],
      requires_human_approval: true, scope: "PROJECT_SHARED", project_id: "project" });
    expect(await runtimeDiscovery.operations["runtime.list"]({}, ctx)).toMatchObject({ installed: [], catalogue: [] });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("proposes only an exact deployed native-capable Project image without allocating it", async () => {
    const image = `registry.cloudflare.com/${"1".repeat(32)}/fde/native@sha256:${"d".repeat(64)}`;
    const native = { image, binding: "DYNAMIC_SANDBOX", memoryMb: 4096, cpuCores: .5, schedulingPolicy: "durable_object", networkPolicy: "none",
      projectRuntime: { id: "native-tools", capabilities: ["extension.native_execute"] },
      marketplace: { id: "native-tools-market", name: "Native tools", description: "Project native tools.", category: "compute", exportedBinaries: ["native-tool"] } };
    const ctx = { env: { tenantId: "tenant", spaceId: "space", projectId: "project", containerRuntimeInventory: async () => ({ installed: [],
      catalogue: deployedContainerCatalogue(JSON.stringify([native]), ["DYNAMIC_SANDBOX"], [image]), projectRuntimeImages: deployedProjectRuntimeImages(JSON.stringify([native]), ["DYNAMIC_SANDBOX"], [image]) }) },
      run: async () => undefined } as never;
    expect(await runtimeDiscovery.operations["runtime.find"]({ binary: "native-tool" }, ctx)).toMatchObject({ status: "installation_required",
      candidates: [{ id: "native-tools-market", project_runtime_capabilities: ["extension.native_execute"] }], scope: "PROJECT_SHARED" });
  });

  it("recommends the assistant workspace only when discovery has no project scope", async () => {
    const ctx = { env: { tenantId: "tenant", spaceId: "space", containerRuntimeInventory: async () => ({ installed: [], catalogue: [
      { id: "ffmpeg", name: "FFmpeg", description: "media", category: "media", available: true, exported_binaries: ["ffmpeg"] },
    ] }) }, run: async () => undefined } as never;
    expect(await runtimeDiscovery.operations["runtime.find"]({ binary: "ffmpeg" }, ctx)).toMatchObject({
      status: "installation_required", scope: "SPACE_ASSISTANT", workspace: "space_assistant",
    });
  });

  it("returns only actor-scoped installed commands and rejects invalid binary names", async () => {
    const installed = { tenantId: "tenant", spaceId: "space", projectId: "project", installationId: "instance-1",
      extensionId: "ext_runtime_ffmpeg", contract: { id: "ffmpeg", image: pin("a").image, exportedBinaries: ["ffmpeg", "ffprobe"] } };
    const ctx = { env: { tenantId: "tenant", spaceId: "space", projectId: "project", containerRuntimeInventory: async () => ({ installed: [installed], catalogue: [],
      projectRuntimeImages: [{ image: installed.contract.image, capabilities: ["extension.native_execute"] }] }) }, run: async () => undefined } as never;
    expect(await runtimeDiscovery.operations["runtime.find"]({ binary: "ffmpeg" }, ctx)).toMatchObject({ status: "installed", candidates: [{ command: "ext_runtime_ffmpeg/ffmpeg/ffmpeg" }] });
    await expect(runtimeDiscovery.operations["runtime.find"]({ binary: "../ffmpeg" }, ctx)).rejects.toThrow("runtime_binary_invalid");
  });
});
