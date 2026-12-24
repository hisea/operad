// Opening a task's folder in an editor (../src/logic/editor.ts): the editors and the chosen one as a signal, and
// the button of the opened task's bar (boards TaskEditor*). The calls that reach the Mac (the app's own module,
// desktop.json, `open`) are given by the app (./ports.ts), so a page that shows a task builds without them.
import { inputModality, platform, signal, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { EditorChoice, NO_EDITORS, type Editor, type EditorCalls, type EditorState } from "../src/logic/editor";
import { ICON_END_SHIFT, scaled } from "../src/logic/toolbaredge";
import { WORDS } from "../src/logic/words";
import { interfaceScale } from "./scale";
import { FILL } from "./motion";
import { edgeOn, Icon, type ToolbarEdge } from "./ui";

/** Only a Mac has `open` and the register of apps. */
export const editorListed = platform.os === "macos";

/** What Settings at Editor shows, as last read. */
export const editors = signal<EditorState>(NO_EDITORS);

const none = (): Promise<never> => Promise.reject(new Error("no editor calls here"));
let calls: EditorCalls = { installed: none, choose: none, read: none, write: none, run: none };

/** The app gives the calls once, at its start. */
export function editorCallsWith(given: EditorCalls): void {
  calls = given;
}

const choice = new EditorChoice(
  {
    installed: (ids) => calls.installed(ids),
    choose: () => calls.choose(),
    read: () => calls.read(),
    write: (editor) => calls.write(editor),
    run: (program, args) => calls.run(program, args),
  },
  (state) => editors.set(state),
);

/** Reads the file and the installed editors again; what was shown stays when that fails. */
export function readEditors(): void {
  void choice.read().catch((error: unknown) => console.log(`editors: ${error instanceof Error ? error.message : String(error)}`));
}

export function chooseEditor(editor: Editor): void {
  void choice.pick(editor).catch((error: unknown) => console.log(`editor: ${error instanceof Error ? error.message : String(error)}`));
}

/** "Other app…": the system's panel. A choice that is not an app is left aside. */
export function chooseOtherEditor(): void {
  void choice.other().catch((error: unknown) => console.log(`editor: ${error instanceof Error ? error.message : String(error)}`));
}

export const openInEditor = (folder: string) => choice.open(folder);

export function EditorButton(props: {
  readonly taskId: string;
  readonly onPress: () => void;
  /** The folder is on another machine: the button is drawn disabled, takes no press and says why. */
  readonly elsewhere?: boolean;
  /** The last thing of the toolbar: it ends on the edge, as the More dots do. */
  readonly edge?: ToolbarEdge;
}) {
  const hovered = signal(false);
  const focused = signal(false);
  const off = () => props.elsewhere === true;
  const tone = () => (off() ? "weak" : hovered() ? "ink" : focused() && inputModality() === "keyboard" ? "mid" : "weak");
  return (
    <BaseButton
      testID={`editor:${props.taskId}`}
      accessibilityLabel={WORDS.openInEditor}
      accessibilityDescription={off() ? WORDS.folderElsewhere : undefined}
      tooltip={<Text class="text-xs text-ink">{off() ? WORDS.folderElsewhere : WORDS.openInEditor}</Text>}
      disabled={off()}
      onPress={props.onPress}
      onMouseEnter={() => hovered.set(true)}
      onMouseLeave={() => hovered.set(false)}
      onFocusIn={() => focused.set(true)}
      onFocusOut={() => focused.set(false)}
      style={edgeOn(props.edge) ? [FILL, { marginRight: scaled(ICON_END_SHIFT, interfaceScale()) }] : FILL}
      class={`size-(--size-control) shrink-0 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-now ${off() ? "opacity-45" : "hover:bg-fill"}`}
    >
      {() => {
        const shown = tone();
        return (
          <View testID={`tone:${shown}`}>
            <Icon name="code" color={token(shown)} />
          </View>
        );
      }}
    </BaseButton>
  );
}
