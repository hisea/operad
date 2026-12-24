// The menu bar's panel alone, for `nsh test` (panel.test.tsx): the panel of
// ./panel.tsx on a model built from fixed inbox and usage rows, in whatever
// language and theme the test opens it with. What a choice does is written in
// the line under it, and the panel's height as it is reported.
import { host, mount, setFontScale, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { Inbox, TaskSummary, Usage } from "../src/api/operad-api";
import { isScale, textScale } from "../src/logic/fonts";
import { panelModel } from "../src/logic/tray";
import { shownLanguage } from "./language";
import { Panel, PanelWindows } from "./panel";
import { scale } from "./scale";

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

const ACCEPTS_INBOX: Inbox = {
  items: [
    {
      kind: "task",
      task: task("t4", "Keep the core fixed", {
        state: "pending",
        reason: "changes files only the person accepts: docs/adr/0002-core-boundary.md, src/agents/access/index.ts",
      }),
    },
  ],
};

const LONG_TITLE = "手机令牌被撤销后重新配对，并确认已经打开的聊天、任务和设置都还能继续使用";
const LONG_REASON = "等待验收，测试已经通过，但合并前还需要检查主分支上的测试和 lint，并确认没有其他任务在同一队列里等待";
const LONG_NOTE = "the server did not answer in time, so the last reading was kept; these numbers may be old and the row says why it could not be read again just now";

const LONG_INBOX: Inbox = {
  items: [
    {
      kind: "task",
      task: task("lt1", LONG_TITLE, { state: "pending", reason: LONG_REASON, updatedAt: NOW - 2 * MINUTE }),
    },
    {
      kind: "question",
      chat: "chat-lt2",
      question: {
        id: "q1",
        text: "当手机的令牌被撤销后，应用应该如何处理它已经显示的聊天、任务和设置？",
        askedAt: NOW - 9 * MINUTE,
      },
      task: task("lt2", "桌面端在 nsh 上运行以及菜单栏面板的列宽和长文字的显示", { step: "work", updatedAt: NOW - 9 * MINUTE }),
    },
    { kind: "login", prompt: "登录 Tailscale 账户以继续使用这台电脑的 tailnet 节点", url: "https://login.tailscale.com/a/xyz" },
  ],
};

const LONG_USAGE: Usage[] = [
  {
    id: "claude",
    title: "Claude Max 20x",
    windows: [{ label: "5h", leftPercent: 100, resetsAt: NOW + 105 * MINUTE }],
    checkedAt: NOW - MINUTE,
    stale: false,
  },
  {
    id: "codex",
    title: "OpenCode Go",
    windows: [{ label: "7d", leftPercent: 64, resetsAt: NOW + (5 * 24 + 10) * HOUR }],
    checkedAt: NOW - MINUTE,
    stale: false,
  },
  {
    id: "grok",
    title: "Antigravity",
    windows: [{ label: "5h", leftPercent: 58, resetsAt: NOW + 220 * MINUTE }],
    checkedAt: NOW - 2 * MINUTE,
    stale: false,
  },
  { id: "pi", title: "Grok Premium", windows: [], stale: true, error: LONG_NOTE },
  {
    id: "extra",
    title: "OpenCode Go Extra",
    windows: [{ label: "5h", leftPercent: 77, resetsAt: NOW + 305 * MINUTE }],
    checkedAt: NOW - 2 * MINUTE,
    stale: false,
  },
];

const cap = Number((host.params as Record<string, unknown> | undefined)?.["maxHeight"]);
const scenario = String((host.params as Record<string, unknown> | undefined)?.["scenario"] ?? "full");
// The interface size, as Settings sets it.
const size = Number((host.params as Record<string, unknown> | undefined)?.["scale"] ?? 100);
if (isScale(size)) {
  scale.set(size);
  setFontScale(textScale(size));
}

function App() {
  const chosen = signal("");
  const height = signal(0);
  const model = (): ReturnType<typeof panelModel> => {
    // Read the language, so the words follow a change of it.
    shownLanguage();
    if (scenario === "accepts") return panelModel({ inbox: ACCEPTS_INBOX, usage: [], now: NOW });
    return scenario === "empty"
      ? panelModel({ inbox: { items: [] }, usage: [], now: NOW })
      : scenario === "failed"
        ? panelModel({ inbox: undefined, usage: [], usageFailure: "the server does not answer", now: NOW })
        : scenario === "long"
          ? panelModel({ inbox: LONG_INBOX, usage: LONG_USAGE, now: NOW })
          : scenario === "waiting"
            ? panelModel({ inbox: INBOX, usage: [], now: NOW })
            : scenario === "usage"
              ? panelModel({ inbox: { items: [] }, usage: USAGE, now: NOW })
              : panelModel({ inbox: INBOX, usage: USAGE, now: NOW });
  };
  // The panel in its own window, as a click on the tray icon opens it.
  const windows = new PanelWindows({ model, choose: () => undefined, opened: () => undefined, clock: { now: () => NOW } });
  return (
    <View class="flex-1 bg-ground">
      <Text testID="chosen">{chosen()}</Text>
      <Text testID="height">{String(height())}</Text>
      <View testID="open-window" focusable={false} class="absolute top-0 right-0" onPress={() => windows.click({ origin: { x: 600, y: 0 }, size: { width: 24, height: 24 } })}>
        <Text>window</Text>
      </View>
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
