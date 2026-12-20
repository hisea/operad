// An opened task: for now an empty page with the task's title and the way back
// (step 2 fills it with the task and its chat).
import { safeAreaInsets, Text, View } from "nsh";
import { Title } from "../../desktop/app/ui";
import { WORDS } from "../../desktop/src/logic/words";
import type { Opened } from "./inbox";
import { BackButton } from "./ui";

export function TaskPage(props: { readonly opened: Opened; readonly onBack: () => void }) {
  const insets = safeAreaInsets();
  return (
    <View testID="task-page" class="flex-1 bg-sheet">
      <View class="shrink-0 flex-row items-center px-[6px] pb-1" style={{ paddingTop: insets().top }}>
        <BackButton label={WORDS.inbox} accessibilityLabel={WORDS.backTo(WORDS.inbox)} onPress={props.onBack} />
        <View class="flex-1" />
        {props.opened.task === undefined ? null : (
          <Text testID="task-id" class="font-mono text-xs text-weak">
            {props.opened.task}
          </Text>
        )}
        <View class="flex-1" />
        <View class="w-11" />
      </View>
      <View class="px-5 pt-[6px]">
        <Title text={props.opened.title} />
      </View>
    </View>
  );
}
