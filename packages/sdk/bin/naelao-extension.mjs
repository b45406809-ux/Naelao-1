#!/usr/bin/env -S node --no-warnings
// Check, sign and pack a Naelao extension. A package is a folder holding manifest.json and the files it names.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exportExtensionPublisherPublicKey, generateExtensionPublisherKeyPair } from "@naelao/agent-sdk";
import { checkProjectExtension, signProjectExtension } from "../dist/index.js";

const usage = `naelao-extension keygen <key-file>
naelao-extension check <folder>
naelao-extension pack <folder> --key <key-file> [--instance name] [--out install.json]`;
const [command, target, ...rest] = process.argv.slice(2);
const option = name => { const at = rest.indexOf(name); return at >= 0 ? rest[at + 1] : undefined; };
const curve = { name: "ECDSA", namedCurve: "P-256" };

function load(folder) {
  const manifest = JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));
  const parts = manifest.bundle?.primitives ?? [];
  const names = [...parts.map(part => part.component ?? part.handlerScript ?? (part.kind === "workflow" ? part.entry : undefined)),
    ...(manifest.widgetSubscriptions ?? []).map(item => item.component)].filter(name => typeof name === "string" && /^\.\/[A-Za-z0-9._-]+$/.test(name));
  return { manifest, artifacts: Object.fromEntries([...new Set(names)].map(name => [name, readFileSync(join(folder, name), "utf8")])) };
}

async function main() {
  if (command === "keygen" && target) {
    const keys = await generateExtensionPublisherKeyPair();
    const saved = { privateKey: await crypto.subtle.exportKey("jwk", keys.privateKey), publicKey: await crypto.subtle.exportKey("jwk", keys.publicKey) };
    writeFileSync(target, JSON.stringify(saved), { mode: 0o600, flag: "wx" });
    console.log(`Key saved to ${target}. Keep it private and out of git.\nRegister this public key once per Space:`);
    console.log(await exportExtensionPublisherPublicKey(keys.publicKey));
  } else if (command === "check" && target) {
    const checked = checkProjectExtension(load(target));
    if (checked.ok) return console.log("OK: the package passes the install rules. Your code is compiled when you install.");
    console.error(`${checked.problem.code}\n${checked.problem.hint ?? ""}`);
    process.exitCode = 1;
  } else if (command === "pack" && target && option("--key")) {
    const saved = JSON.parse(readFileSync(option("--key"), "utf8"));
    const keys = { privateKey: await crypto.subtle.importKey("jwk", saved.privateKey, curve, false, ["sign"]),
      publicKey: await crypto.subtle.importKey("jwk", saved.publicKey, curve, true, ["verify"]) };
    const body = await signProjectExtension({ ...load(target), keys, instanceKey: option("--instance") });
    const out = option("--out") ?? "install.json";
    writeFileSync(out, JSON.stringify(body));
    console.log(`Wrote ${out}. Send it to POST /v1/spaces/<space>/projects/<project>/extensions.`);
  } else {
    console.error(usage);
    process.exitCode = 2;
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
