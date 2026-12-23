/**
 * The update a release carries for the installed app: `latest.json`, its
 * signature and the archive (`scripts/release.ts` makes and checks them).
 * nsh's updater in the app takes the manifest only when the signature is the
 * one of the key the app was built with, so the release is checked the same
 * way before anyone is offered it.
 */

import { createHash, createPublicKey, verify } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { archiveName, releaseUrl } from "./release-cask.ts";

export const UPDATE_MANIFEST = "latest.json";
export const UPDATE_SIGNATURE = "latest.json.sig";
/** nsh signs this and then the manifest, so no other signature of the key passes for one. */
const CONTEXT = Buffer.from("nsh-updater-manifest\0");
const PLATFORM = "macos-aarch64";

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Whether `signature` (the text of `latest.json.sig`) is the one of `publicKey` (`nsh keygen`'s `.pub`) over `manifest`. */
export function manifestSigned(publicKey: string, manifest: Uint8Array, signature: string): boolean {
  try {
    const x = Buffer.from(publicKey.trim(), "base64").toString("base64url");
    const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x }, format: "jwk" });
    return verify(null, Buffer.concat([CONTEXT, manifest]), key, Buffer.from(signature.trim(), "base64"));
  } catch {
    return false;
  }
}

/** The names of the update's files among a release's assets. */
export function updateFiles(version: string): readonly string[] {
  return [UPDATE_MANIFEST, UPDATE_SIGNATURE, archiveName(version)];
}

/** Why the files in `folder` are no update an installed app takes to `version`; empty when they are one. */
export function updateProblems(folder: string, version: string, publicKey: string): string[] {
  const missing = updateFiles(version).filter((name) => !existsSync(join(folder, name)));
  if (missing.length > 0) return missing.map((name) => `there is no ${name}`);
  const manifest = readFileSync(join(folder, UPDATE_MANIFEST));
  if (!manifestSigned(publicKey, manifest, readFileSync(join(folder, UPDATE_SIGNATURE), "utf8"))) {
    return [`${UPDATE_SIGNATURE} is not a signature of ${UPDATE_MANIFEST} by the app's updater key`];
  }
  const said = JSON.parse(manifest.toString("utf8")) as {
    version?: unknown;
    platforms?: Record<string, { url?: unknown; sha256?: unknown; size?: unknown } | undefined>;
  };
  if (said.version !== version) return [`${UPDATE_MANIFEST} is of version ${String(said.version)}, not ${version}`];
  const asset = said.platforms?.[PLATFORM];
  const url = `${releaseUrl(version)}/${archiveName(version)}`;
  if (asset?.url !== url) return [`${UPDATE_MANIFEST} does not name ${url} for ${PLATFORM}`];
  const archive = join(folder, archiveName(version));
  if (asset.size !== statSync(archive).size || asset.sha256 !== sha256Of(readFileSync(archive))) {
    return [`${archiveName(version)} is not the archive ${UPDATE_MANIFEST} names`];
  }
  return [];
}
