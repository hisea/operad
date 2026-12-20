// Pair (board Pair): a typed address and token. The token goes to the
// keychain and the address to storage only once the server takes the token
// (the session does that). The board's camera frame comes in step 4 with the
// QR scanner: its place is left out, not drawn dead.
import { keyboardFrame, safeAreaInsets, Scroll, signal, Text, View } from "nsh";
import { pairInputOf } from "../../desktop/src/logic/pairing";
import { pairKeyboard } from "../../desktop/src/logic/phonefields";
import { WORDS } from "../../desktop/src/logic/words";
import type { Connection } from "./connection";
import { Field, PrimaryButton } from "./ui";

/** An example of an address, as the board shows it in the empty field. */
const ADDRESS_EXAMPLE = "http://192.168.1.20:8766";

export function PairPage(props: { readonly connection: Connection }) {
  const insets = safeAreaInsets();
  const address = signal("");
  const token = signal("");
  const busy = signal(false);
  const input = () => pairInputOf({ link: "", address: address(), token: token() });
  const problem = (): string | undefined => {
    const state = props.connection.state();
    return state === undefined || state.state === "running" ? undefined : state.message;
  };
  const pair = async (): Promise<void> => {
    const now = input();
    if (now === undefined || busy()) return;
    busy.set(true);
    try {
      await props.connection.pair(now);
    } finally {
      busy.set(false);
    }
  };
  return (
    <View testID="pair" class="flex-1 bg-sheet">
      <Scroll testID="pair-scroll" class="flex-1" contentClass="gap-5 px-5 pb-5" keyboardShouldPersistTaps="handled">
        <View style={{ height: insets().top + 16 }} />
        <Text testID="page-title" role="header" class="text-(length:--size-title) leading-[34px] font-semibold tracking-[-0.018em] text-ink">
          {WORDS.pair}
        </Text>
        <Field label={WORDS.address} testID="address" value={address} onChange={(value) => address.set(value)} onSubmit={() => void pair()} placeholder={ADDRESS_EXAMPLE} keyboard={pairKeyboard("address")} />
        <Field label={WORDS.token} testID="token" value={token} onChange={(value) => token.set(value)} onSubmit={() => void pair()} keyboard={pairKeyboard("token")} />
        {() => {
          const line = problem();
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
