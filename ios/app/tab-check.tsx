// A harness for pages.test.tsx, never part of the app: the app's root, and a button for each tab that does what a
// press on the system's tab bar does (a headless run has no system tab bar).
import { mount, View } from "nsh";
import { Button } from "nsh/base";
import { PHONE_TABS, tabTitle, type PhoneTab } from "../../desktop/src/logic/phonetabs";
import { Root } from "./root";

function Check() {
  let choose: ((tab: PhoneTab) => void) | undefined;
  return (
    <View class="flex-1">
      <View class="flex-1">
        <Root onChoose={(next) => (choose = next)} />
      </View>
      <View class="shrink-0 flex-row">
        {PHONE_TABS.map((entry) => (
          <Button testID={`go:${entry.tab}`} accessibilityLabel={tabTitle(entry.tab)} onPress={() => choose?.(entry.tab)} class="size-1" />
        ))}
      </View>
    </View>
  );
}

mount(Check);
