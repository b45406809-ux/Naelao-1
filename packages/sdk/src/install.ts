import {
  canonicalExtensionManifestForPublisher, checkProjectInstallArtifacts, checkProjectInstallRules, explainExtensionError,
  signExtensionPublisherRelease, validateProjectInstallManifest, type ExtensionManifest,
} from "@naelao/agent-sdk";

export interface ProjectExtensionPackage {
  /** The full extension manifest, as you would post it to Naelao. */
  manifest: unknown;
  /** File contents keyed by the paths the manifest names, such as "./board.html". */
  artifacts: Readonly<Record<string, string>>;
}
export type ProjectExtensionCheck =
  | { ok: true; manifest: ExtensionManifest }
  | { ok: false; problem: { code: string; hint?: string } };

const refused = (code: string): ProjectExtensionCheck => {
  const hint = explainExtensionError(code);
  return { ok: false, problem: { code, ...(hint ? { hint } : {}) } };
};

/** Applies the host's install rules on your machine. It does not compile your code, check your publisher key or
 * your plan, or install anything: the host does those. */
export function checkProjectExtension(input: ProjectExtensionPackage): ProjectExtensionCheck {
  let manifest: ExtensionManifest;
  try {
    manifest = validateProjectInstallManifest(input.manifest);
    checkProjectInstallRules(manifest);
  } catch (error) { return refused(error instanceof Error ? error.message : "invalid_manifest"); }
  const problem = checkProjectInstallArtifacts(manifest, input.artifacts);
  if (problem) return refused(problem);
  let total = 0;
  for (const [path, source] of Object.entries(input.artifacts)) {
    if (typeof source !== "string" || source.includes("\u0000")) return refused("extension_artifact_invalid");
    const size = new TextEncoder().encode(source).byteLength;
    total += size;
    if (!size || size > (/\.(?:ts|js)$/.test(path) ? 262_144 : 512_000) || total > 2_000_000) return refused("extension_artifact_size_limit");
  }
  return { ok: true, manifest };
}

/** Checks a package and signs it with your own publisher key. The result is the body of
 * `POST /v1/spaces/:spaceId/projects/:projectId/extensions`. Your private key never leaves your machine. */
export async function signProjectExtension(input: ProjectExtensionPackage & { keys: CryptoKeyPair; instanceKey?: string }) {
  const checked = checkProjectExtension(input);
  if (!checked.ok) throw new Error(checked.problem.code);
  const signed = await signExtensionPublisherRelease({ privateKey: input.keys.privateKey, publicKey: input.keys.publicKey,
    manifestJson: canonicalExtensionManifestForPublisher(input.manifest), artifacts: input.artifacts });
  return { manifest: input.manifest, artifacts: input.artifacts, instanceKey: input.instanceKey ?? "default",
    publisherSignature: { key_id: signed.keyId, signature: signed.signature } };
}
