/**
 * The addresses the server listens on, in `$OPERAD_HOME/listen.json` (schema in
 * `listen.schema.json`). 127.0.0.1 is always one of them: the lead, the desktop
 * app and `isLocalRequest` rely on it. Any other must be a loopback address or
 * a private address of this machine; `0.0.0.0` and `::` are refused.
 */

import { readFile } from "node:fs/promises";
import { isIP, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { isMissingFile, isRecord, messageOf } from "../platform/support.ts";

export const LISTEN_SETTINGS_FILE = "listen.json";

/** The address the server always listens on. */
export const LOOPBACK_ADDRESS = "127.0.0.1";

/** The JSON Schema of the listen settings (also shipped as `listen.schema.json`). */
export const LISTEN_SETTINGS = {
  type: "object",
  properties: {
    addresses: {
      type: "array",
      title: "Addresses",
      items: { type: "string", minLength: 1 },
      default: [LOOPBACK_ADDRESS],
      description: "The addresses the server listens on. 0.0.0.0, :: and public addresses are refused.",
    },
  },
  additionalProperties: false,
};

export function listenSettingsPath(home: string): string {
  return join(home, LISTEN_SETTINGS_FILE);
}

export type ListenSettingsRead =
  | { readonly ok: true; readonly addresses: readonly string[] }
  | { readonly ok: false; readonly message: string };

function invalid(path: string, detail: string): ListenSettingsRead {
  return { ok: false, message: `the listen settings file "${path}" ${detail}` };
}

/** Reads `listen.json`; a missing file is the default, 127.0.0.1 only. */
export async function readListenSettings(home: string): Promise<ListenSettingsRead> {
  const path = listenSettingsPath(home);
  let rawText: string;
  try {
    rawText = await readFile(path, "utf8");
  } catch (error) {
    if (isMissingFile(error)) return { ok: true, addresses: [LOOPBACK_ADDRESS] };
    return invalid(path, `cannot be read: ${messageOf(error)}`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(rawText);
  } catch (error) {
    return invalid(path, `is not valid JSON: ${messageOf(error)}`);
  }
  if (!isRecord(raw)) return invalid(path, "must be a JSON object");
  for (const key of Object.keys(raw)) {
    if (key !== "addresses") return invalid(path, `has unknown field "${key}"`);
  }
  const addresses = raw["addresses"];
  if (addresses === undefined) return { ok: true, addresses: [LOOPBACK_ADDRESS] };
  if (!Array.isArray(addresses)) return invalid(path, "addresses must be a list");
  const given: string[] = [];
  for (const [index, value] of addresses.entries()) {
    if (typeof value !== "string" || value.trim().length === 0) {
      return invalid(path, `addresses[${index}] must be a non-empty string`);
    }
    given.push(value.trim());
  }
  return { ok: true, addresses: given };
}

// --- addresses ---------------------------------------------------------------

type Kind = "unspecified" | "loopback" | "private" | "public";

interface Parsed {
  /** Two addresses are the same when their keys are. */
  readonly key: string;
  readonly kind: Kind;
}

function parseV4(text: string): bigint {
  return text.split(".").reduce((all, part) => all * 256n + BigInt(part), 0n);
}

function parseV6(text: string): bigint | undefined {
  let rest = text.toLowerCase();
  if (rest.includes(".")) {
    const colon = rest.lastIndexOf(":");
    const tail = parseV4(rest.slice(colon + 1));
    rest = `${rest.slice(0, colon + 1)}${(tail >> 16n).toString(16)}:${(tail & 0xffffn).toString(16)}`;
  }
  const halves = rest.split("::");
  if (halves.length > 2) return undefined;
  const groups = (part: string | undefined): string[] => (part === undefined || part === "" ? [] : part.split(":"));
  const head = groups(halves[0]);
  const tail = groups(halves[1]);
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return undefined;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  return all.reduce((sum, group) => sum * 65536n + BigInt(`0x${group}`), 0n);
}

function parseAddress(text: string): Parsed | undefined {
  const family = isIP(text);
  if (family === 4) {
    const value = parseV4(text);
    const first = Number(value >> 24n);
    const second = Number((value >> 16n) & 255n);
    let kind: Kind = "public";
    if (value === 0n) kind = "unspecified";
    else if (first === 127) kind = "loopback";
    else if (first === 10 || (first === 172 && second >= 16 && second <= 31) || (first === 192 && second === 168)) {
      kind = "private";
    }
    return { key: `4:${value}`, kind };
  }
  if (family === 6 && !text.includes("%")) {
    const value = parseV6(text);
    if (value === undefined) return undefined;
    let kind: Kind = "public";
    if (value === 0n) kind = "unspecified";
    else if (value === 1n) kind = "loopback";
    else if (value >> 121n === 0x7en) kind = "private";
    return { key: `6:${value}`, kind };
  }
  return undefined;
}

/** What `os.networkInterfaces()` returns, as far as this reads it. */
export type Interfaces = Readonly<Record<string, readonly { readonly address: string }[] | undefined>>;

export type ListenCheck =
  | { readonly ok: true; readonly addresses: readonly string[] }
  | { readonly ok: false; readonly message: string };

/**
 * The addresses to listen on: 127.0.0.1 first, then each configured address
 * once. Refuses `0.0.0.0`, `::`, a public address and one no interface has,
 * with one line naming the address.
 */
export function checkListenAddresses(
  configured: readonly string[],
  interfaces: Interfaces = networkInterfaces(),
): ListenCheck {
  const have = new Set<string>();
  for (const list of Object.values(interfaces)) {
    for (const entry of list ?? []) {
      const parsed = parseAddress(entry.address);
      if (parsed !== undefined) have.add(parsed.key);
    }
  }
  const seen = new Set<string>([parseAddress(LOOPBACK_ADDRESS)?.key ?? ""]);
  const addresses = [LOOPBACK_ADDRESS];
  for (const address of configured) {
    const refuse = (why: string): ListenCheck => ({ ok: false, message: `cannot listen on ${address}: ${why}` });
    const parsed = parseAddress(address);
    if (parsed === undefined) return refuse("it is not an IP address");
    if (parsed.kind === "unspecified") return refuse("it stands for every address of this machine");
    if (parsed.kind === "public") return refuse("it is not a private address");
    if (seen.has(parsed.key)) continue;
    if (!have.has(parsed.key)) return refuse("this machine has no such address");
    seen.add(parsed.key);
    addresses.push(address);
  }
  return { ok: true, addresses };
}

/** The configured private addresses, in the order given: the ones a phone can reach. */
export function lanAddresses(configured: readonly string[]): readonly string[] {
  return configured.filter((address) => parseAddress(address)?.kind === "private");
}

/** `http://host:port`, with an IPv6 address in brackets. */
export function originOf(address: string, port: number): string {
  return `http://${isIPv4(address) ? address : `[${address}]`}:${port}`;
}
