// A bot's settings on the phone: Memory only, opened from the "⋯" of the bot's own chat. The switch of the bot's
// automatic reflecting is drawn as the board BotMemory draws it, with its line under the well, and Reflect now under
// that; Dreaming has no board and follows those rows. The other settings of a bot are on the desktop. The logic is the
// desktop's form (desktop/src/logic/botform.ts): a choice is sent at once, and a refusal stands under its own row.
import { cleanup, computed, Scroll, signal, Text, View } from "nsh";
import { Switch } from "nsh/base";
import type { OperadClient } from "../../desktop/src/api/operad-api";
import { BotSettingsForm, type SettingsClient } from "../../desktop/src/logic/botform";
import { WORDS } from "../../desktop/src/logic/words";
import type { Connection } from "./connection";
import { Block } from "./settings";
import { ActionButton, GroupHeading, NavBar } from "./ui";

/** The requests of the form, each to the client of that moment. */
function clientOf(connection: Connection): SettingsClient {
  const ask = <T,>(call: (client: OperadClient) => Promise<T>): Promise<T> => {
    const client = connection.client();
    return client === undefined ? Promise.reject(new Error(WORDS.reconnecting)) : call(client);
  };
  return {
    readBot: (id) => ask((client) => client.readBot(id)),
    readBotOptions: () => ask((client) => client.readBotOptions()),
    changeBot: (id, body) => ask((client) => client.changeBot(id, body)),
    deleteBot: (id) => ask((client) => client.deleteBot(id)),
    startReview: (id) => ask((client) => client.startReview(id)),
    startDreaming: (id) => ask((client) => client.startDreaming(id)),
  };
}

/** One switch in a well, its line under it, what the server refused, and the button that starts it now. */
function MemoryRow(props: {
  readonly name: string;
  readonly label: string;
  readonly line: string;
  readonly on: () => boolean;
  readonly onChange: (on: boolean) => void;
  readonly start: string;
  readonly onStart: () => void;
  readonly problem: () => string | undefined;
}) {
  return (
    <View testID={`row:${props.name}`}>
      <Block>
        <View class="min-h-[52px] flex-row items-center gap-3 px-4">
          <Text class="flex-1 text-base text-ink">{props.label}</Text>
          <Switch
            testID={`${props.name}-switch`}
            accessibilityLabel={props.label}
            checked={props.on()}
            onChange={({ checked }) => props.onChange(checked)}
            class="items-center justify-center focus-visible:ring-2 focus-visible:ring-now"
            trackClass="h-[30px] w-[50px] justify-center rounded-full bg-faint p-[2px] checked:bg-ok"
            thumbClass="size-[26px] rounded-full bg-sheet checked:translate-x-5"
          />
        </View>
      </Block>
      <Text class="mx-4 mt-2 text-sm leading-5 text-weak">{props.line}</Text>
      {() => {
        const problem = props.problem();
        return problem === undefined ? null : (
          <Text testID={`problem:${props.name}`} role="alert" class="mx-4 mt-2 text-sm leading-5 text-err">
            {problem}
          </Text>
        );
      }}
      <View class="mt-3 flex-row px-4">
        <ActionButton label={props.start} kind="fill" compact testID={`${props.name}-now`} onPress={props.onStart} />
      </View>
    </View>
  );
}

/** The settings of one bot; the way back is its chat's. */
export function BotSettingsPage(props: { readonly connection: Connection; readonly bot: string; readonly from: string; readonly onBack: () => void }) {
  const tick = signal(0);
  const form = new BotSettingsForm(clientOf(props.connection), props.bot, () => tick.update((count) => count + 1), props.onBack);
  cleanup(() => form.dispose());
  cleanup(props.connection.changes.subscribe((change) => form.changed(change)));
  void form.load();
  const read = <T,>(get: () => T): (() => T) =>
    computed(() => {
      tick();
      return get();
    });
  const ready = read(() => form.draft !== undefined);
  const failed = read(() => form.loadFailed);
  const reflects = read(() => form.draft?.autoReview === true);
  const dreams = read(() => form.draft?.dreaming === true);
  const problems = read(() => form.problems);
  return (
    <View testID="bot-settings" class="flex-1 bg-sheet">
      <NavBar back={props.from} onBack={props.onBack} />
      <Text testID="page-title" role="header" class="shrink-0 px-5 pt-1 pb-[10px] text-(length:--size-title) leading-[34px] font-semibold tracking-[-0.018em] text-ink">
        {WORDS.settings}
      </Text>
      {() => {
        const line = failed();
        if (line !== undefined) {
          return (
            <View class="items-start gap-3 px-5">
              <Text testID="bot-settings-failed" role="alert" class="text-base leading-[22px] text-err">{line}</Text>
              <ActionButton label={WORDS.tryAgain} kind="fill" compact testID="retry-bot-settings" onPress={() => void form.load()} />
            </View>
          );
        }
        if (!ready()) return null;
        return (
          <Scroll class="flex-1" contentClass="gap-[22px] px-3 pb-6">
            <View>
              <GroupHeading text={WORDS.memory} testID="heading:memory" below="mb-2" />
              <MemoryRow
                name="review"
                label={WORDS.reviewAutomatically}
                line={WORDS.reviewAutomaticallyLine}
                on={reflects}
                onChange={(on) => form.choose({ autoReview: on })}
                start={WORDS.reviewNow}
                onStart={() => void form.reviewNow()}
                problem={() => problems().fields.memory}
              />
            </View>
            <MemoryRow
              name="dreaming"
              label={WORDS.dreaming}
              line={WORDS.dreamingLine}
              on={dreams}
              onChange={(on) => form.choose({ dreaming: on })}
              start={WORDS.dreamNow}
              onStart={() => void form.dreamNow()}
              problem={() => problems().fields.dreaming}
            />
            {() => {
              const other = problems().form;
              return other === undefined ? null : (
                <Text testID="problem:form" role="alert" class="mx-4 text-sm leading-5 text-err">{other}</Text>
              );
            }}
          </Scroll>
        );
      }}
    </View>
  );
}
