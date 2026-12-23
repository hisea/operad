// A bot's empty Main chat (boards FirstBotChat, FirstBotChatDark, FirstBotChatAdd): the bot's name and that it is
// ready, a line, and three rows at the foot of the chat. What they say and do is ../src/logic/firstchat.ts.
import { Scroll, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { FIRST_ROWS } from "../src/logic/firstchat";
import { WORDS } from "../src/logic/words";
import { FILL } from "./motion";
import { Icon } from "./ui";

export function FirstChat(props: { readonly name: () => string; readonly columnClass: string; readonly onStart: (start: string) => void }) {
  return (
    <View testID="first-chat" class="min-h-0 flex-1 flex-col justify-end">
      <Scroll class="min-h-0 shrink" contentClass="w-full px-[calc(var(--u)*32)] pt-[calc(var(--u)*16)] pb-[calc(var(--u)*20)]">
        <View class={`w-full self-center ${props.columnClass}`}>
          <Text role="header" testID="first-chat-title" class="text-base leading-[22px] font-semibold text-ink">
            {WORDS.botReady(props.name())}
          </Text>
          <Text testID="first-chat-line" class="mt-[calc(var(--u)*4)] mb-[calc(var(--u)*12)] text-(length:--fs-ui-14) leading-5 text-mid">
            {WORDS.writeBelow}
          </Text>
          <View class="gap-[calc(var(--u)*2)] rounded-(--radius-16) bg-well p-[calc(var(--u)*4)]">
            {FIRST_ROWS.map((row) => (
              <BaseButton
                testID={`first:${row.id}`}
                accessibilityLabel={row.title()}
                onPress={() => props.onStart(row.start())}
                style={FILL}
                class="min-h-[52px] w-full flex-row items-center gap-[calc(var(--u)*12)] rounded-(--radius-12) px-[calc(var(--u)*12)] py-[calc(var(--u)*8)] hover:bg-hov focus-visible:ring-2 focus-visible:ring-now"
              >
                <View class="shrink-0">
                  <Icon name={row.icon} color={token("mid")} size={16} />
                </View>
                <View class="min-w-0 flex-1">
                  <Text class="text-(length:--fs-ui-14) leading-5 font-medium text-ink">{row.title()}</Text>
                  <Text class="text-(length:--fs-ui-13) leading-[18px] text-weak">{row.line()}</Text>
                </View>
              </BaseButton>
            ))}
          </View>
        </View>
      </Scroll>
    </View>
  );
}
