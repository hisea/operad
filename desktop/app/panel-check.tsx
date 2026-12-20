// The menu bar's panel alone, for `nsh test` (panel.test.tsx): the panel of
// ./panel.tsx on a model built from fixed inbox and usage rows, in whatever
// language and theme the test opens it with. What a choice does is written in
// the line under it, and the panel's height as it is reported.
import { host, mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { Inbox, TaskSummary, Usage } from "../src/api/operad-api";
import { panelModel } from "../src/logic/tray";
import { shownLanguage } from "./language";
import { Panel } from "./panel";

/** The clock's time the rows were read at. */
export const NOW = 1_000 * 3_600_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

const task = (id: string, title: string, extra: Partial<TaskSummary> = {}): TaskSummary => ({
  id,
  title,
  owner: { type: "project", id: "p1" },
  state: "working",
  queue: "default",
  chat: `chat-${id}`,
  createdAt: NOW - HOUR,
  updatedAt: NOW - 2 * MINUTE,
  ...extra,
});

const INBOX: Inbox = {
  items: [
    { kind: "task", task: task("t1", "Phone: pair again after a token is revoked", { state: "pending", reason: "Waiting for acceptance, checks passed" }) },
    { kind: "task", task: task("t3", "Telegram: send a long report as one message", { state: "pending", reason: "Checks failed", updatedAt: NOW - 31 * MINUTE }) },
    {
      kind: "question",
      chat: "chat-t2",
      question: { id: "q1", text: "When a phone's token is revoked, what should the app do with the chats it already shows?", askedAt: NOW - 9 * MINUTE },
      task: task("t2", "Desktop on nsh", { step: "work" }),
    },
    { kind: "login", prompt: "Log in to Tailscale", url: "https://login.tailscale.com/a/abc" },
  ],
};

const USAGE: Usage[] = [
  {
    id: "claude",
    title: "Claude",
    windows: [
      { label: "5h", leftPercent: 12, resetsAt: NOW + 130 * MINUTE },
      { label: "7d", leftPercent: 64, resetsAt: NOW + (4 * 24 + 6) * HOUR },
    ],
    checkedAt: NOW - MINUTE,
    stale: false,
  },
  { id: "codex", title: "Codex", windows: [{ label: "5h", leftPercent: 58, resetsAt: NOW + 220 * MINUTE }], checkedAt: NOW - 25 * MINUTE, stale: true },
  { id: "grok", title: "Grok", windows: [{ label: "5h", leftPercent: 91, resetsAt: NOW + 305 * MINUTE }], checkedAt: NOW - 2 * MINUTE, stale: false },
  { id: "pi", title: "pi", windows: [], stale: true, error: "pi is not logged in" },
];

const cap = Number((host.params as Record<string, unknown> | undefined)?.["maxHeight"]);
const scenario = String((host.params as Record<string, unknown> | undefined)?.["scenario"] ?? "full");

function App() {
  const chosen = signal("");
  const height = signal(0);
  const model = (): ReturnType<typeof panelModel> => {
    // Read the language, so the words follow a change of it.
    shownLanguage();
    return scenario === "empty"
      ? panelModel({ inbox: { items: [] }, usage: [], now: NOW })
      : scenario === "failed"
        ? panelModel({ inbox: undefined, usage: [], usageFailure: "the server does not answer", now: NOW })
        : scenario === "waiting"
          ? panelModel({ inbox: INBOX, usage: [], now: NOW })
          : scenario === "usage"
            ? panelModel({ inbox: { items: [] }, usage: USAGE, now: NOW })
            : panelModel({ inbox: INBOX, usage: USAGE, now: NOW });
  };
  return (
    <View class="flex-1 bg-ground">
      <Text testID="chosen">{chosen()}</Text>
      <Text testID="height">{String(height())}</Text>
      <Panel
        model={model}
        choose={(action, data) => chosen.set(JSON.stringify({ action, data }))}
        close={() => chosen.set(`${chosen()} closed`)}
        onHeight={(next) => height.set(next)}
        maxHeight={Number.isFinite(cap) ? cap : undefined}
      />
    </View>
  );
}

mount(() => (
  <Window id="main">
    {App}
  </Window>
));
