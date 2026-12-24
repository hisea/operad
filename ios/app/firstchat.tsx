// A bot's empty Main chat on the phone (boards PhoneFirstChat, PhoneFirstChatDark): the bot's name and that it is ready,
// a line, and three rows above the field. What they say and do is the desktop's table (desktop/src/logic/firstchat.ts).
import { Scroll, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { Icon } from "../../desktop/app/ui";
import { FIRST_ROWS } from "../../desktop/src/logic/firstchat";
import { WORDS } from "../../desktop/src/logic/words";

export function FirstChat(props: { readonly name: () => string; readonly onStart: (start: string) => void }) {
  return (
    <View testID="first-chat" class="min-h-0 flex-1 justify-end">
      <Scroll class="min-h-0 shrink" contentClass="w-full px-5 pt-[6px] pb-4" keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled">
        <Text role="header" testID="first-chat-title" class="text-[17px] leading-6 font-semibold text-ink">
          {WORDS.botReady(props.name())}
        </Text>
        <Text testID="first-chat-line" class="mt-1 mb-2 text-sm leading-5 text-mid">
          {WORDS.writeBelow}
        </Text>
        {FIRST_ROWS.map((row, at) => (
          <BaseButton
            testID={`first:${row.id}`}
            accessibilityLabel={row.title()}
            onPress={() => props.onStart(row.start())}
            class={`min-h-[60px] w-full flex-row items-center gap-3 py-2 focus-visible:ring-2 focus-visible:ring-now ${at === 0 ? "" : "border-t border-ink/9"}`}
          >
            <View class="shrink-0">
              <Icon name={row.icon} color={token("mid")} size={18} />
            </View>
            <View class="min-w-0 flex-1">
              <Text class="text-base leading-[22px] font-medium text-ink">{row.title()}</Text>
              <Text class="text-sm leading-[19px] text-weak">{row.line()}</Text>
            </View>
          </BaseButton>
        ))}
      </Scroll>
    </View>
  );
}
