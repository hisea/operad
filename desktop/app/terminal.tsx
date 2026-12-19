// The Terminal page (kept by the owner, 2026-12-16) on nsh's own terminal
// element: the terminals this computer's server keeps, a new one in a
// project's folder or the home folder, and the chosen one on the screen. The
// state is `Terminals` (../src/logic/terminals.ts), held by the app for the
// server in use, so an ended terminal keeps its tab and output until it is
// closed. The server serves terminals only to its own computer; another
// server's refusal is shown as it is.
import { cleanup, computed, signal, Text, token, View, type JSX, type ViewRef } from "nsh";
import { Button as BaseButton, Input, Popover, Terminal } from "nsh/base";
import type { OperadClient, Project } from "../src/api/operad-api";
import { shownOf, terminalName, type Terminals } from "../src/logic/terminals";
import { terminalPalette } from "../src/logic/theme";
import { WORDS } from "../src/logic/words";
import { shadow } from "./raised";
import { currentTheme } from "./theme";
import { terminalFont } from "./typeface";
import { Button, Icon, LoadFailed, Problem as Refusal, Weak as Muted } from "./ui";

/** One terminal on the screen: the output kept and what follows, the keys sent back, its size told to the server. */
function TerminalScreenView(props: { readonly terminals: Terminals; readonly id: string }) {
  const { terminals, id } = props;
  let detach: (() => void) | undefined;
  cleanup(() => detach?.());
  // The Code font and size the person chose (and the scale): its columns and rows follow them, and `onResize` tells the server.
  const font = () => terminalFont(currentTheme().font.mono);
  return (
    <Terminal
      testID={`screen:${id}`}
      class="flex-1 bg-sheet"
      palette={terminalPalette(currentTheme())}
      fontFamily={font().family}
      fontSize={font().size}
      lineHeight={font().lineHeight}
      accessibilityLabel={WORDS.terminal}
      ref={(screen) => {
        detach?.();
        const terminal = terminals.list().find((item) => item.id === id);
        if (terminal === undefined) return;
        detach = terminals.attach(terminal, { reset: () => screen.reset(), write: (data) => screen.write(data) });
        screen.focus();
      }}
      onData={({ data }) => terminals.type(id, data)}
      onResize={(size) => terminals.resize(id, size)}
    />
  );
}

export function TerminalPage(props: { readonly terminals: () => Terminals; readonly version: () => number; readonly client: OperadClient }) {
  const chosen = signal<string | undefined>(undefined);
  const where = signal("");
  const command = signal("");
  // The popover of a new terminal: a login shell or a command, and the folder it starts in.
  const open = signal(false);
  const mode = signal<"shell" | "command">("shell");
  const projects = signal<readonly Project[]>([]);
  let trigger: ViewRef | undefined;
  let firstStop: ViewRef | undefined;
  void props.client.listProjects().then(
    (list) => projects.set(list.projects),
    () => undefined,
  );
  void props.terminals().reload();
  const start = async (): Promise<void> => {
    const started = await props.terminals().start({ project: where(), command: mode() === "command" ? command() : "" });
    if (started === undefined) return;
    command.set("");
    mode.set("shell");
    chosen.set(started.id);
    open.set(false);
  };
  /** The shown terminal's id, which alone decides when the screen is made anew. */
  const shownId = computed(() => {
    props.version();
    return shownOf(props.terminals().list(), chosen())?.id;
  });
  const places = (): readonly { readonly id: string; readonly name: string }[] => [
    ...projects().map((project) => ({ id: project.id, name: project.name ?? project.id })),
    { id: "", name: WORDS.home },
  ];
  const popover = (): JSX.Element => (
    <View testID="new-terminal-popover" role="dialog" accessibilityLabel={WORDS.newTerminal} class="gap-2.5">
      <View role="radiogroup" class="flex-row rounded-(--radius-8) bg-fill p-0.5">
        {(["shell", "command"] as const).map((kind) => (
          <BaseButton
            testID={`mode:${kind}`}
            role="radio"
            accessibilityState={{ checked: mode() === kind }}
            ref={(el) => {
              if (kind === "shell") firstStop = el;
            }}
            onPress={() => mode.set(kind)}
            class={`h-7 flex-1 items-center justify-center rounded-(--radius-6) focus-visible:ring-2 focus-visible:ring-now ${mode() === kind ? "bg-sheet" : ""}`}
          >
            <Text class={mode() === kind ? "text-(length:--fs-ui-13) font-medium text-ink" : "text-(length:--fs-ui-13) text-weak"}>{kind === "shell" ? WORDS.shell : WORDS.command}</Text>
          </BaseButton>
        ))}
      </View>
      {() =>
        mode() === "command" ? (
          <Input
            testID="command"
            autoFocus
            accessibilityLabel={WORDS.command}
            value={command()}
            onChange={({ value }) => command.set(value)}
            onSubmit={() => void start()}
            class="h-(--size-control) rounded-(--radius-8) bg-fill px-3 font-mono text-(length:--fs-code-13) text-ink placeholder:text-weak"
          />
        ) : null
      }
      <View role="radiogroup" class="gap-px">
        {() =>
          places().map((place) => (
            <BaseButton
              testID={`where:${place.id === "" ? "home" : place.id}`}
              role="radio"
              accessibilityState={{ checked: where() === place.id }}
              onPress={() => where.set(place.id)}
              class={`h-8 w-full flex-row items-center gap-2.5 rounded-(--radius-8) px-2.5 focus-visible:ring-2 focus-visible:ring-now ${where() === place.id ? "bg-tint" : ""}`}
            >
              <Icon name="folder" color={token("weak")} size={16} />
              <Text class="line-clamp-1 min-w-0 flex-1 text-(length:--fs-ui-13) text-ink">{place.name}</Text>
              {where() === place.id ? <Icon name="check" color={token("now")} size={16} /> : null}
            </BaseButton>
          ))
        }
      </View>
      <View class="flex-row justify-end gap-1.5">
        <Button label={WORDS.cancel} testID="cancel-terminal" kind="quiet" onPress={() => open.set(false)} />
        <Button label={WORDS.newTerminal} testID="start-terminal" kind="pri" onPress={() => void start()} />
      </View>
    </View>
  );
  return (
    <View class="flex-1 gap-3">
      <View class="min-h-14 flex-row flex-wrap items-center gap-0.5 py-2 pr-[13px] pl-2">
        {() => {
          props.version();
          const load = props.terminals().load();
          const list = load.state === "loaded" ? props.terminals().list() : [];
          const shown = shownOf(list, chosen());
          return (
            <View role="tablist" class="min-w-0 flex-row flex-wrap items-center gap-0.5">
              {list.map((terminal) => {
                const name = terminalName(terminal);
                const selected = shown !== undefined && terminal.id === shown.id;
                return (
                  <View
                    testID={`tabcell:${terminal.id}`}
                    class={selected ? "h-[30px] max-w-full flex-row items-center rounded-(--radius-8) bg-fill" : "h-[30px] max-w-full flex-row items-center rounded-(--radius-8)"}
                  >
                    <View
                      role="tab"
                      accessibilityState={{ selected }}
                      testID={`tab:${terminal.id}`}
                      onPress={() => chosen.set(terminal.id)}
                      class="min-w-0 shrink px-3"
                    >
                      <Text class={selected ? "line-clamp-1 text-(length:--fs-ui-13) font-medium text-ink" : "line-clamp-1 text-(length:--fs-ui-13) text-weak"}>
                        {name}
                      </Text>
                    </View>
                    <View
                      role="button"
                      testID={`close:${terminal.id}`}
                      accessibilityLabel={WORDS.closeTerminalNamed(name)}
                      onPress={() => void props.terminals().close(terminal.id)}
                      class="mr-0.5 size-6 shrink-0 items-center justify-center rounded-full hover:bg-hov"
                    >
                      <Icon name="x" color={token("weak")} />
                    </View>
                  </View>
                );
              })}
            </View>
          );
        }}
        <View class="min-w-4 flex-1" />
        <Popover
          open={open()}
          placement="bottom"
          align="end"
          offset={4}
          onOpenChange={({ open: next }) => open.set(next)}
          onOpen={() => firstStop?.focus()}
          onClose={() => trigger?.focus()}
          popupClass="w-72 rounded-(--radius-16) bg-sheet p-2.5 shadow-lg"
          trigger={
            <BaseButton
              testID="new-terminal"
              ref={(el) => {
                trigger = el;
              }}
              style={{ boxShadow: shadow("lift") }}
              class="h-(--size-control) shrink-0 items-center justify-center rounded-full bg-lift px-3.5 focus-visible:ring-2 focus-visible:ring-now"
            >
              <Text class="text-(length:--fs-ui-13) font-medium text-ink">{WORDS.newTerminal}</Text>
            </BaseButton>
          }
        >
          {popover()}
        </Popover>
      </View>
      {() => {
        props.version();
        const line = props.terminals().refused();
        return line === undefined ? null : <Refusal text={line} />;
      }}
      {() => {
        props.version();
        const load = props.terminals().load();
        if (load.state === "loading") return <Muted text="…" />;
        if (load.state === "failed") {
          return (
            <View class="px-4">
              <LoadFailed testID="terminals-error" retryTestID="retry-terminals" text={load.message} onRetry={() => void props.terminals().reload()} />
            </View>
          );
        }
        if (shownOf(props.terminals().list(), chosen()) === undefined) return <Muted text={WORDS.empty} />;
        return null;
      }}
      {() => {
        const id = shownId();
        if (id === undefined) return null;
        return (
          <View class="flex-1 gap-1">
            {() => {
              props.version();
              const failure = props.terminals().failureOf(id);
              return failure === undefined ? null : <Refusal text={failure} />;
            }}
            <View testID="screen-pad" class="flex-1 px-[26px] py-1.5">
              <TerminalScreenView terminals={props.terminals()} id={id} />
            </View>
          </View>
        );
      }}
    </View>
  );
}
