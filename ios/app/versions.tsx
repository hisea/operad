// The versions under Unpair in Settings (board SettingsVersion): one button of
// two weak lines, centred, the app's version and the server's; a press copies
// both as one text. What the lines say is ../../desktop/src/logic/versions.ts.
import { announce, appInfo, cleanup, Clipboard, effect, signal, Text, untracked, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import { copyLabel } from "../../desktop/src/logic/taskid";
import { ServerVersion, versionLines, versionText, type VersionLine } from "../../desktop/src/logic/versions";
import { WORDS } from "../../desktop/src/logic/words";
import type { Connection } from "./connection";

export function VersionsButton(props: { readonly connection: Connection; readonly away: () => boolean }) {
  const { connection } = props;
  const said = signal<string | undefined>(undefined);
  const server = new ServerVersion((version) => said.set(version));
  // Read for each server the app connects to, and again after a reconnection.
  effect(() => {
    const client = connection.client();
    untracked(() => void server.read(client));
  });
  cleanup(
    connection.changes.subscribe((change) => {
      if (change.reconnected) void server.read(connection.client());
    }),
  );
  const lines = (): readonly VersionLine[] =>
    versionLines({
      app: appInfo().version,
      server: props.away() ? undefined : { name: WORDS.thisComputer, version: said() },
    });
  const copy = (): void => {
    const word = WORDS.copied;
    void Clipboard.writeText(versionText(lines())).then((done) => {
      if (done !== "failed") announce(word);
    });
  };
  return (
    <View class="items-center">
      <BaseButton
        testID="versions"
        accessibilityLabel={copyLabel(WORDS.copy, versionText(lines()))}
        onPress={copy}
        class="min-h-11 max-w-full items-center justify-center rounded-(--radius-12) px-4 py-1 focus-visible:ring-2 focus-visible:ring-now"
      >
        {() =>
          lines().map((line, at) => (
            <Text testID={`version-line:${at}`} class="text-center text-xs leading-4 tabular-nums text-weak">
              {`${line.name} ${line.version}`}
            </Text>
          ))
        }
      </BaseButton>
    </View>
  );
}
