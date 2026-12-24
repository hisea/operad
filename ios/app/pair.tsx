// Pair (board Pair): the camera in its frame, and a typed address and token. A code the camera reads pairs at once
// when it is the pairing link of `operad pair`, and is refused in a line of the word table when it is anything else.
// The token goes to the keychain and the address to storage only once the server takes the token (the session does
// that). Without a camera, or when the person does not allow it, the frame and its line are left out and the fields stay.
//
// A `.ts.net` address while the phone's tailnet node does not run brings the node's group (./nodesection.tsx) under
// the fields, so that a new phone can switch the node on and log in here. It stays until the pairing is done or the
// address is another one. When the node comes to run, an attempt that failed for want of it is made again, once.
import { effect, Keyboard, keyboardFrame, lifecycle, safeAreaInsets, Scroll, signal, Text, untracked, View } from "nsh";
import type { ScrollRef } from "nsh/types";
import { needsHttps } from "../../desktop/src/logic/address";
import type { PairInput, ServerState } from "../../desktop/src/logic/host";
import { pairInputOf } from "../../desktop/src/logic/pairing";
import { pairKeyboard } from "../../desktop/src/logic/phonefields";
import { readScannedLink, refusalLine, type PairLinkRefusal } from "../../desktop/src/logic/pairlink";
import { problemOf } from "../../desktop/src/logic/session";
import { WORDS } from "../../desktop/src/logic/words";
import type { Connection } from "./connection";
import { nodeEnabled, nodeState } from "./node";
import { NodeSection } from "./nodesection";
import { cameraState, ScannerFrame } from "./scanner";
import { Field, PrimaryButton } from "./ui";

/** An example of an address, as the board shows it in the empty field. */
const ADDRESS_EXAMPLE = "http://192.168.1.20:8766";

/** The address as a URL; one typed without a scheme reads as the pairing reads it, plain HTTP. */
function addressUrl(address: string): URL | undefined {
  const given = address.trim();
  try {
    return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(given) ? given : `http://${given}`);
  } catch {
    return undefined;
  }
}

/** The host of a `.ts.net` address; undefined for any other. */
function tailnetHost(address: string): string | undefined {
  const host = addressUrl(address)?.hostname.toLowerCase().replace(/\.+$/, "");
  return host?.endsWith(".ts.net") === true ? host : undefined;
}

export function PairPage(props: { readonly connection: Connection }) {
  const insets = safeAreaInsets();
  const address = signal("");
  const token = signal("");
  const busy = signal(false);
  const camera = cameraState();
  // Why the last code the camera read is no pairing link; the line follows the language.
  const refused = signal<PairLinkRefusal | undefined>(undefined);
  const input = () => pairInputOf({ link: "", address: address(), token: token() });
  const running = (): boolean => nodeState().state === "running";

  // Whether the node's group is on the page.
  const nodeShown = signal(false);
  effect(() => {
    const tailnet = tailnetHost(address()) !== undefined;
    const up = running();
    untracked(() => {
      if (!tailnet) nodeShown.set(false);
      else if (!up) nodeShown.set(true);
    });
  });
  // The failure that says the node is off: its line goes once the switch is on.
  const nodeOff = signal<ServerState | undefined>(undefined);
  // The attempt that waits for the node to run, and whether the page has made its one attempt by itself.
  let waiting: PairInput | undefined;
  let retried = false;
  // The scanned code that filled the fields: the camera reads it again while it is in view.
  let filled: PairInput | undefined;
  const inFields = (given: PairInput): boolean => address() === given.address && token() === given.token;

  // The keyboard goes away and the page is scrolled to its end, where the group is, until a field is changed.
  let scroll: ScrollRef | undefined;
  let following = false;
  const follow = (): void => {
    if (following) scroll?.scrollToEnd({ animated: false });
  };
  const showNode = (): void => {
    Keyboard.dismiss();
    following = true;
    follow();
  };

  const pairWith = async (now: PairInput): Promise<void> => {
    if (busy()) return;
    busy.set(true);
    waiting = undefined;
    const given = now.address ?? "";
    const host = tailnetHost(given);
    if (host !== undefined && !running()) showNode();
    try {
      await props.connection.pair(now);
    } finally {
      busy.set(false);
    }
    const state = props.connection.state();
    if (host === undefined || state?.state !== "failed") return;
    nodeOff.set(state.message?.endsWith(WORDS.tailnetNodeOff(host)) === true ? state : undefined);
    // Waits for the node only: the address can be paired with, and the fields still hold what was tried.
    const url = addressUrl(given);
    if (running() || url === undefined || needsHttps(url.href) || !inFields(now)) return;
    waiting = now;
    showNode();
  };
  const pair = async (): Promise<void> => {
    const now = input();
    if (now !== undefined) await pairWith(now);
  };
  // The node runs and the app is in front: the waiting attempt is made.
  effect(() => {
    const ready = running() && lifecycle() === "active";
    untracked(() => {
      const now = waiting;
      if (!ready || retried || now === undefined) return;
      retried = true;
      void pairWith(now);
    });
  });
  const changed = (field: typeof address, value: string): void => {
    refused.set(undefined);
    if (value !== field()) {
      waiting = undefined;
      following = false;
    }
    field.set(value);
  };
  const read = (text: string): void => {
    const found = readScannedLink(text);
    refused.set(found.ok ? undefined : found.refusal);
    if (!found.ok) return;
    const code = found.input;
    if (filled !== undefined && filled.address === code.address && filled.token === code.token && inFields(filled)) return;
    // The node has to be switched on and logged in first: the fields keep the code, so it need not be read again.
    if (tailnetHost(code.address ?? "") !== undefined && !running()) {
      address.set(code.address ?? "");
      token.set(code.token ?? "");
      filled = code;
    }
    void pairWith(code);
  };
  const problemLine = () => {
    const why = refused();
    const state = props.connection.state();
    const line = why !== undefined ? refusalLine(why) : state === nodeOff() && nodeEnabled() ? undefined : problemOf(state);
    return line === undefined ? null : (
      <Text testID="pair-problem" role="alert" class="text-sm leading-5 text-err">
        {line}
      </Text>
    );
  };
  return (
    <View testID="pair" class="flex-1 bg-sheet">
      <Scroll testID="pair-scroll" ref={(el: ScrollRef) => (scroll = el)} class="flex-1" contentClass="gap-5 px-5 pb-5" keyboardShouldPersistTaps="handled">
        <View style={{ height: insets().top + 16 }} />
        <Text testID="page-title" role="header" class="text-(length:--size-title) leading-[34px] font-semibold tracking-[-0.018em] text-ink">
          {WORDS.pair}
        </Text>
        {() => (camera() === "ready" ? <ScannerFrame state={camera} active={() => !busy()} onRead={read} /> : null)}
        <Field label={WORDS.address} testID="address" value={address} onChange={(value) => changed(address, value)} onSubmit={() => void pair()} placeholder={ADDRESS_EXAMPLE} keyboard={pairKeyboard("address")} />
        <Field label={WORDS.token} testID="token" value={token} onChange={(value) => changed(token, value)} onSubmit={() => void pair()} keyboard={pairKeyboard("token")} />
        {() =>
          nodeShown() ? (
            <View testID="pair-node" class="gap-5" onLayout={follow}>
              {problemLine}
              <NodeSection />
            </View>
          ) : (
            problemLine
          )
        }
      </Scroll>
      <View class="shrink-0 flex-row px-5" style={{ paddingBottom: Math.max(34, keyboardFrame().height) }}>
        {() => <PrimaryButton testID="pair-button" label={WORDS.pair} disabled={input() === undefined || busy()} onPress={() => void pair()} />}
      </View>
    </View>
  );
}
