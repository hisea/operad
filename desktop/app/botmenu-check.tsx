// The menu on the model's name (./botmenu.tsx) alone, for `nsh test` (botmenu.test.tsx): the models, the one chosen
// and whether the bot's own is in force come from the host's params; what is chosen is written under the menu.
import { host, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { ChatSettings } from "../src/api/operad-api";
import type { MenuList } from "../src/logic/botmenu";
import { shownLanguage } from "./language";
import { ModelMenu } from "./botmenu";

const params = (host.params ?? {}) as Record<string, unknown>;
const models = (params["models"] as string[] | undefined) ?? [];
const modelOptions = params["modelOptions"] as { readonly value: string; readonly displayName?: string }[] | undefined;
const chosen = params["chosen"] as string | undefined;

function App() {
  // Read the language, so the words follow a change of it.
  shownLanguage();
  const open = signal<MenuList | "menu" | undefined>(undefined);
  const made = signal("nothing yet");
  const settings: ChatSettings = {
    model: chosen === undefined ? { value: models[0], isDefault: true } : { value: chosen, isDefault: false },
    effort: { isDefault: true },
    access: { value: "plan", isDefault: true },
    options: { models, ...(modelOptions === undefined ? {} : { modelOptions }), typed: false, efforts: ["low", "high"], access: ["plan", "edits", "full"] },
  };
  return (
    <View class="h-full justify-end bg-sheet p-6">
      <Text testID="made">{made()}</Text>
      <Text testID="state">{open() ?? "closed"}</Text>
      <View class="flex-row">
        <ModelMenu settings={settings} agent="claude" model={models[0]} context={undefined} open={open} onChoose={(list, value) => made.set(`${list}=${value ?? "default"}`)} />
      </View>
    </View>
  );
}

mount(() => (
  <Window id="main">
    {App}
  </Window>
));
