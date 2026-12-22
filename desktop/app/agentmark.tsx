// The agents' marks as views, for the desktop app and the phone
// (desktop/design/boards/AgentIcons.dc.html): who wrote a reply, and the mark
// before a model's word or an agent's name. Their drawings are
// ../src/logic/agentmarks.

import { Image, Text, token, View } from "nsh";
import { agentMarkSource } from "../src/logic/agentmarks";
import { agentMark } from "../src/logic/chatpage";

const SIZE = { 13: "size-[13px]", 14: "size-3.5" } as const;

/**
 * The mark of `agent` in `color`, read by no screen reader; an agent with none
 * leaves its room empty, so what follows stays in line.
 */
export function AgentIcon(props: { readonly agent: string | undefined; readonly color: string; readonly size?: 13 | 14 }) {
  const box = (): string => `${SIZE[props.size ?? 14]} shrink-0`;
  return (
    <>
      {() => {
        const source = agentMarkSource(props.agent, props.color);
        return source === undefined ? <View class={box()} /> : <Image testID={`agent-mark:${props.agent ?? ""}`} src={source} class={box()} />;
      }}
    </>
  );
}

/**
 * The circle before who wrote a reply: the agent's mark, or its first letter
 * when it has none. A screen reader hears the agent's name, unless the circle is
 * `decorative`: a bot's chat names the bot beside it.
 */
export function AgentCircle(props: { readonly testID?: string; readonly agent: string; readonly decorative?: boolean }) {
  return (
    <View
      {...(props.testID === undefined ? {} : { testID: props.testID })}
      {...(props.decorative === true ? { accessibilityElementsHidden: true } : { role: "image", accessible: true, accessibilityLabel: props.agent })}
      class="size-[22px] shrink-0 items-center justify-center rounded-full bg-fill"
    >
      {() =>
        agentMarkSource(props.agent, token("ink")) === undefined ? (
          <Text class="text-xs leading-none font-semibold text-mid">{agentMark(props.agent)}</Text>
        ) : (
          <AgentIcon agent={props.agent} color={token("ink")} size={13} />
        )
      }
    </View>
  );
}
