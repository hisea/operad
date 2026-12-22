/**
 * Which addresses the apps refuse in plain HTTP: the token would cross networks
 * unencrypted. The rule and its cases are the Swift app's
 * (`PairingAddress.needsHTTPS`, `ios/Operad/Pairing/PairingCode.swift`).
 */
import { isTailnetUrl, parseIpv4, parseIpv6Bytes } from "./tailnet";

/** What an app takes in plain HTTP beyond the rule both share. */
export interface PlainHttpRule {
  /**
   * Take a tailnet address (`*.ts.net`, a Tailscale IP address) too. The desktop
   * does: a server whose tailnet has no HTTPS certificates gives out an
   * `http://` address, and the computer's own Tailscale encrypts the way there.
   * The phone does not, as the Swift app did not.
   */
  readonly tailnet?: boolean;
}

/** An IPv4 address on this network: loopback, private or link-local. */
function onThisNetwork(address: number): boolean {
  const first = address >>> 24;
  const second = (address >>> 16) & 0xff;
  return (
    first === 127 ||
    first === 10 ||
    (first === 172 && (second & 0xf0) === 16) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254)
  );
}

function ipv6NeedsHttps(name: string): boolean {
  const bytes = parseIpv6Bytes(name);
  if (bytes === undefined) return true;
  // ::1
  if (bytes.every((byte, at) => byte === (at === 15 ? 1 : 0))) return false;
  // An IPv4-mapped address (::ffff:a.b.c.d) is the IPv4 address it carries.
  if (bytes.subarray(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return !onThisNetwork(bytes.subarray(12).reduce((all, byte) => all * 256 + byte, 0));
  }
  const uniqueLocal = ((bytes[0] ?? 0) & 0xfe) === 0xfc;
  const linkLocal = bytes[0] === 0xfe && ((bytes[1] ?? 0) & 0xc0) === 0x80;
  return !(uniqueLocal || linkLocal);
}

/** The host as `new URL` writes it, which is what `fetch` dials; undefined when it is no host. */
function hostOf(address: string): string | undefined {
  try {
    return new URL(address).hostname;
  } catch {
    return undefined;
  }
}

/**
 * Whether the app refuses plain HTTP to `address`. Plain HTTP is only for an
 * address on this network: loopback, a private or link-local IP address (10/8,
 * 172.16/12, 192.168/16, 169.254/16, fc00::/7, fe80::/10), a `.local` name or
 * a name without a dot. Everything else needs https, a public IP address and a
 * tailnet address (`*.ts.net`, 100.64/10) included, unless `rule` takes it.
 *
 * `new URL` has already made one spelling of the odd ones: every way to write
 * an IPv4 address is dotted decimal, IPv6 is compressed hex in brackets (an
 * IPv4 address inside it too), and a name is lowercase ASCII. It keeps trailing
 * dots on a name, so they are taken off here and the rest is read again.
 * What `new URL` cannot read is not refused here: nothing can be sent to it.
 */
export function needsHttps(address: string, rule: PlainHttpRule = {}): boolean {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  if (rule.tailnet === true && isTailnetUrl(url)) return false;
  let name = url.hostname;
  if (name.startsWith("[")) return ipv6NeedsHttps(name.slice(1, -1));
  if (name.endsWith(".")) {
    const bare = name.replace(/\.+$/, "");
    const again = bare === "" ? undefined : hostOf(`http://${bare}`);
    if (again === undefined) return true;
    name = again;
  }
  const ipv4 = parseIpv4(name);
  if (ipv4 !== undefined) return !onThisNetwork(ipv4);
  if (name === "localhost" || name.endsWith(".localhost")) return false;
  return name.includes(".") && !name.endsWith(".local");
}
