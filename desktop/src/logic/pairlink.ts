// What a scanned QR code may say: the pairing link `operad pair` shows,
// `operad://pair?url=<address>&token=<token>`, and nothing else. A code that
// is anything else is refused with one line from the word table; no line ever
// holds what was scanned, as the code carries the token.
import { needsHttps } from "./address";
import type { PairInput } from "./host";
import { WORDS } from "./words";

export type PairLinkRefusal = "notLink" | "notOperad" | "notPairing" | "noAddress" | "badAddress" | "plainHttp" | "noToken";

export type ScannedLink = { readonly ok: true; readonly input: PairInput } | { readonly ok: false; readonly refusal: PairLinkRefusal };

/** The line that says why a code is no pairing link, in the language in use. */
export function refusalLine(refusal: PairLinkRefusal): string {
  switch (refusal) {
    case "notLink":
      return WORDS.scanNotLink;
    case "notOperad":
      return WORDS.scanNotOperad;
    case "notPairing":
      return WORDS.scanNotPairing;
    case "noAddress":
      return WORDS.scanNoAddress;
    case "badAddress":
      return WORDS.scanBadAddress;
    case "plainHttp":
      return WORDS.plainHttp;
    case "noToken":
      return WORDS.scanNoToken;
  }
}

const LINK = new RegExp("^([a-z][a-z0-9+.-]*):(?://([^/?#]*))?([^?#]*)(?:\\?([^#]*))?(?:#.*)?$", "i");

/** Whether `text` is an http or https address with a host and no credentials. */
function isServerAddress(text: string): boolean {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return false;
  }
  return (url.protocol === "http:" || url.protocol === "https:") && url.hostname !== "" && url.username === "" && url.password === "";
}

/** Reads a scanned text: the pairing it holds, or why it is not one. */
export function readScannedLink(text: string): ScannedLink {
  const given = text.trim();
  if (given === "" || /\s/.test(given)) return { ok: false, refusal: "notLink" };
  const found = LINK.exec(given);
  if (found === null || found[1]?.toLowerCase() !== "operad") return { ok: false, refusal: "notOperad" };
  if ((found[2] ?? "").toLowerCase() !== "pair" || (found[3] ?? "") !== "") return { ok: false, refusal: "notPairing" };
  const query = new URLSearchParams(found[4] ?? "");
  const address = (query.get("url") ?? "").trim();
  if (address === "") return { ok: false, refusal: "noAddress" };
  if (!isServerAddress(address)) return { ok: false, refusal: "badAddress" };
  if (needsHttps(address)) return { ok: false, refusal: "plainHttp" };
  const token = (query.get("token") ?? "").trim();
  if (token === "") return { ok: false, refusal: "noToken" };
  return { ok: true, input: { address, token } };
}
