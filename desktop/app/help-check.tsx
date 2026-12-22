// The Help page alone, for `nsh test` (help.test.tsx), on the manual the app carries. A press on `ctl:zh` puts the
// language in Chinese and draws the page again; `opened` shows the links the page opened in the browser.
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { setWordsLanguage } from "../src/logic/words";
import { HelpPage } from "./help";

const generation = signal(0);
const openedLinks = signal<readonly string[]>([]);

mount(() => (
  <Window id="main" title="help">
    <View class="flex-1 flex-col bg-ground">
      <View
        testID="ctl:zh"
        focusable={false}
        class="h-6 px-2"
        onPress={() => {
          setWordsLanguage("zh-Hans");
          generation.update((count) => count + 1);
        }}
      >
        <Text class="text-xs">zh</Text>
      </View>
      <Text testID="opened">{() => `opened ${openedLinks().join(" | ")}`}</Text>
      <View class="flex-1 min-h-0 flex-row">
        {/* The room the sidebar takes in the app. */}
        <View class="w-[196px] shrink-0" />
        <View class="flex-1 min-w-0 min-h-0">
          {() => {
            generation();
            return <HelpPage openLink={(url) => openedLinks.update((now) => [...now, url])} />;
          }}
        </View>
      </View>
    </View>
  </Window>
));
