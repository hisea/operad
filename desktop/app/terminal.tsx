// The Terminal page (kept by the owner, 2026-12-16) on nsh's own terminal
// element: the terminals this computer's server keeps, a new one in a
// project's folder or the home folder, and the chosen one on the screen. The
// state is `Terminals` (../src/logic/terminals.ts), held by the app for the
// server in use, so an ended terminal keeps its tab and output until it is
// closed. The server serves terminals only to its own computer; another
// server's refusal is shown as it is.
import { cleanup, computed, signal, Text, View } from "nsh";
import { Input, Terminal } from "nsh/base";
import type { OperadClient, Project } from "../src/api/operad-api";
import { shownOf, terminalName, type Terminals } from "../src/logic/terminals";
import { WORDS } from "../src/logic/words";
import { Button, Muted, Refusal, Title } from "./pages";

/** One terminal on the screen: the output kept and what follows, the keys sent back, its size told to the server. */
function TerminalScreenView(props: { readonly terminals: Terminals; readonly id: string }) {
  const { terminals, id } = props;
  let detach: (() => void) | undefined;
  cleanup(() => detach?.());
  return (
    <Terminal
      testID={`screen:${id}`}
      class="flex-1 rounded-md bg-muted p-1"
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
  const projects = signal<readonly Project[]>([]);
  void props.client.listProjects().then(
    (list) => projects.set(list.projects),
    () => undefined,
  );
  void props.terminals().reload();
  const start = async (): Promise<void> => {
    const started = await props.terminals().start({ project: where(), command: command() });
    if (started === undefined) return;
    command.set("");
    chosen.set(started.id);
  };
  /** The shown terminal's id, which alone decides when the screen is made anew. */
  const shownId = computed(() => {
    props.version();
    return shownOf(props.terminals().list(), chosen())?.id;
  });
  return (
    <View class="flex-1 gap-3">
      <Title text={WORDS.terminal} />
      <View class="flex-row flex-wrap items-center gap-2">
        {() =>
          [{ id: "", name: WORDS.home }, ...projects().map((project) => ({ id: project.id, name: project.name ?? project.id }))].map((place) => (
            <View
              role="radio"
              accessibilityState={{ checked: where() === place.id }}
              testID={`where:${place.id === "" ? "home" : place.id}`}
              onPress={() => where.set(place.id)}
              class={where() === place.id ? "rounded-md bg-primary px-2 py-1" : "rounded-md border border-border px-2 py-1"}
            >
              <Text class={where() === place.id ? "text-sm text-primary-foreground" : "text-sm text-foreground"}>{place.name}</Text>
            </View>
          ))
        }
      </View>
      <View class="flex-row items-center gap-2">
        <Input
          testID="command"
          placeholder={WORDS.shell}
          accessibilityLabel={WORDS.command}
          value={command()}
          onChange={({ value }) => command.set(value)}
          onSubmit={() => void start()}
          class="flex-1 rounded-md border border-border px-2 py-1 text-sm text-foreground"
        />
        <Button label={WORDS.newTerminal} testID="new-terminal" onPress={() => void start()} />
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
        if (load.state === "failed") return <Refusal text={load.message} />;
        const list = props.terminals().list();
        const shown = shownOf(list, chosen());
        if (shown === undefined) return <Muted text={WORDS.empty} />;
        return (
          <View role="tablist" class="flex-row flex-wrap gap-2">
            {list.map((terminal) => {
              const name = terminalName(terminal);
              const selected = terminal.id === shown.id;
              return (
                <View class={selected ? "max-w-full flex-row items-center rounded-md bg-muted" : "max-w-full flex-row items-center rounded-md"}>
                  <View
                    role="tab"
                    accessibilityState={{ selected }}
                    testID={`tab:${terminal.id}`}
                    onPress={() => chosen.set(terminal.id)}
                    class="min-w-0 shrink px-2 py-1"
                  >
                    <Text class={selected ? "line-clamp-1 text-sm font-medium text-foreground" : "line-clamp-1 text-sm text-muted-foreground"}>
                      {name}
                    </Text>
                  </View>
                  <View
                    role="button"
                    testID={`close:${terminal.id}`}
                    accessibilityLabel={`${WORDS.closeTerminal} ${name}`}
                    onPress={() => void props.terminals().close(terminal.id)}
                    class="px-2 py-1"
                  >
                    <Text class="text-sm text-muted-foreground">×</Text>
                  </View>
                </View>
              );
            })}
          </View>
        );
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
            <TerminalScreenView terminals={props.terminals()} id={id} />
          </View>
        );
      }}
    </View>
  );
}
