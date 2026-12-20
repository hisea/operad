// Pair (board Pair): the camera in its frame, and a typed address and token. A code the camera reads pairs at once
// when it is the pairing link of `operad pair`, and is refused in a line of the word table when it is anything else.
// The token goes to the keychain and the address to storage only once the server takes the token (the session does
// that). Without a camera, or when the person does not allow it, the frame and its line are left out and the fields stay.
import { keyboardFrame, safeAreaInsets, Scroll, signal, Text, View } from "nsh";
import type { PairInput } from "../../desktop/src/logic/host";
import { pairInputOf } from "../../desktop/src/logic/pairing";
import { pairKeyboard } from "../../desktop/src/logic/phonefields";
import { readScannedLink, refusalLine, type PairLinkRefusal } from "../../desktop/src/logic/pairlink";
import { WORDS } from "../../desktop/src/logic/words";
import type { Connection } from "./connection";
import { cameraState, ScannerFrame } from "./scanner";
import { Field, PrimaryButton } from "./ui";

/** An example of an address, as the board shows it in the empty field. */
const ADDRESS_EXAMPLE = "http://192.168.1.20:8766";

export function PairPage(props: { readonly connection: Connection }) {
  const insets = safeAreaInsets();
  const address = signal("");
  const token = signal("");
  const busy = signal(false);
  const camera = cameraState();
  // Why the last code the camera read is no pairing link; the line follows the language.
  const refused = signal<PairLinkRefusal | undefined>(undefined);
  const input = () => pairInputOf({ link: "", address: address(), token: token() });
  const problem = (): string | undefined => {
    const state = props.connection.state();
    return state === undefined || state.state === "running" ? undefined : state.message;
  };
  const pairWith = async (now: PairInput): Promise<void> => {
    if (busy()) return;
    busy.set(true);
    try {
      await props.connection.pair(now);
    } finally {
      busy.set(false);
    }
  };
  const pair = async (): Promise<void> => {
    const now = input();
    if (now !== undefined) await pairWith(now);
  };
  const read = (text: string): void => {
    if (busy()) return;
    const found = readScannedLink(text);
    refused.set(found.ok ? undefined : found.refusal);
    if (found.ok) void pairWith(found.input);
  };
  return (
    <View testID="pair" class="flex-1 bg-sheet">
      <Scroll testID="pair-scroll" class="flex-1" contentClass="gap-5 px-5 pb-5" keyboardShouldPersistTaps="handled">
        <View style={{ height: insets().top + 16 }} />
        <Text testID="page-title" role="header" class="text-(length:--size-title) leading-[34px] font-semibold tracking-[-0.018em] text-ink">
          {WORDS.pair}
        </Text>
        {() => (camera() === "ready" ? <ScannerFrame state={camera} active={() => !busy()} onRead={read} /> : null)}
        <Field label={WORDS.address} testID="address" value={address} onChange={(value) => {
          refused.set(undefined);
          address.set(value);
        }} onSubmit={() => void pair()} placeholder={ADDRESS_EXAMPLE} keyboard={pairKeyboard("address")} />
        <Field label={WORDS.token} testID="token" value={token} onChange={(value) => {
          refused.set(undefined);
          token.set(value);
        }} onSubmit={() => void pair()} keyboard={pairKeyboard("token")} />
        {() => {
          const why = refused();
          const line = why === undefined ? problem() : refusalLine(why);
          return line === undefined ? null : (
            <Text testID="pair-problem" role="alert" class="text-sm leading-5 text-err">
              {line}
            </Text>
          );
        }}
      </Scroll>
      <View class="shrink-0 flex-row px-5" style={{ paddingBottom: Math.max(34, keyboardFrame().height) }}>
        {() => <PrimaryButton testID="pair-button" label={WORDS.pair} disabled={input() === undefined || busy()} onPress={() => void pair()} />}
      </View>
    </View>
  );
}
