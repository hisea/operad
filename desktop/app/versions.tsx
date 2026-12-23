// The versions at the bottom of the left column of Settings (boards
// SettingsVersion*): one button of two weak lines, the app's version and the
// server's. A press copies both as one text; the check mark then stands in
// place of the copy icon. What the lines say is ../src/logic/versions.ts.
import { announce, appInfo, cleanup, Clipboard, Image, signal, Text, token, View } from "nsh";
import { Button as BaseButton } from "nsh/base";
import type { OperadClient } from "../src/api/operad-api";
import { copyMarkSource } from "../src/logic/taskchip";
import { checkMarkSource, copyId, copyLabel, copyMark } from "../src/logic/taskid";
import { ServerVersion, VERSIONS_COPIED_MS, versionLines, versionText, type VersionLine } from "../src/logic/versions";
import { WORDS } from "../src/logic/words";
import { changes } from "./changes";
import { fadeWhen, FILL, rules } from "./motion";
import { TIMERS } from "./taskid";

/**
 * The lines for the server `client` reaches: its version is read now and again
 * after a reconnection, and its line is left out while the app is not connected.
 */
export function shownVersions(props: {
  readonly client: OperadClient;
  readonly connected: () => boolean;
  readonly computer: () => string;
}): () => readonly VersionLine[] {
  const said = signal<string | undefined>(undefined);
  const server = new ServerVersion((version) => said.set(version));
  void server.read(props.client);
  cleanup(
    changes.subscribe((change) => {
      if (change.reconnected) void server.read(props.client);
    }),
  );
  return () =>
    versionLines({
      app: appInfo().version,
      server: props.connected() ? { name: props.computer(), version: said() } : undefined,
    });
}

export function VersionsButton(props: { readonly lines: () => readonly VersionLine[] }) {
  const copied = signal(false);
  const under = signal(false);
  const mark = copyMark(TIMERS, (shown) => copied.set(shown), VERSIONS_COPIED_MS);
  cleanup(() => mark.hide());
  const check = fadeWhen("check", rules().copy.inMs, copied, rules().copy.outMs);
  const copy = (): void => {
    const word = WORDS.copied;
    void copyId(versionText(props.lines()), (text) => Clipboard.writeText(text), mark).then((done) => {
      if (done) announce(word);
    });
  };
  return (
    <BaseButton
      testID="versions"
      accessibilityLabel={copyLabel(WORDS.copy, versionText(props.lines()))}
      onPress={copy}
      onMouseEnter={() => under.set(true)}
      onMouseLeave={() => under.set(false)}
      style={FILL}
      class="group relative w-[176px] flex-row items-center rounded-(--radius-10) px-[calc(var(--u)*12)] py-[calc(var(--u)*6)] hover:bg-ink/5 focus-visible:ring-2 focus-visible:ring-now"
    >
      <View class="min-w-0 flex-1">
        {() =>
          props.lines().map((line, at) => (
            <View testID={`version-line:${at}`} class="flex-row gap-[calc(var(--u)*6)]">
              <Text testID={`version-name:${at}`} class="min-w-0 shrink text-xs leading-4 text-weak line-clamp-1">
                {line.name}
              </Text>
              <Text testID={`version-number:${at}`} class="shrink-0 text-xs leading-4 tabular-nums text-weak">
                {line.version}
              </Text>
            </View>
          ))
        }
      </View>
      <View class="absolute top-0 right-[calc(var(--u)*10)] bottom-0 justify-center">
        {() =>
          check.present() ? (
            <View style={check.style()}>
              <Image testID="versions-copied" src={checkMarkSource(token("ok"))} class="size-[calc(var(--u)*12)]" />
            </View>
          ) : (
            <View testID="versions-copy-mark" class="opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
              <Image testID="versions-copy" src={copyMarkSource(token(under() ? "ink" : "mid"))} class="size-[calc(var(--u)*12)]" />
            </View>
          )
        }
      </View>
    </BaseButton>
  );
}
