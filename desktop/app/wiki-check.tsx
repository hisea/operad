// The Wiki page alone, for `nsh test` (wiki.test.tsx), on a fake of the generated client: a wiki of six notes in
// folders, one of which links to a note nobody wrote, and a search of the text that finds "top-5". The test's presses
// empty the wiki (`ctl:empty`), take RULES.md away after the list (`ctl:gone`), put the language in Chinese and draw the page
// again (`ctl:zh`), and show what was asked (`calls`).
import { mount, signal, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import type { OperadClient, WikiEntry, WikiNote } from "../src/api/operad-api";
import { OperadApiError } from "../src/api/operad-api";
import { setWordsLanguage } from "../src/logic/words";
import { WikiPage } from "./wiki";

const NOTES: WikiEntry[] = [
  { path: "README.md", name: "README" },
  { path: "RULES.md", name: "RULES" },
  { path: "学习/README.md", name: "README" },
  { path: "学习/agent-memory.md", name: "agent-memory" },
  { path: "学习/claude-code.md", name: "claude-code" },
  { path: "学习/笔记/xMemory.md", name: "xMemory" },
  { path: "tools/git.md", name: "git" },
];

const MEMORY: WikiNote = {
  path: "学习/agent-memory.md",
  name: "agent-memory",
  title: "Agent Memory：记忆系统与前沿论文",
  tags: ["学习", "agent", "memory", "论文"],
  text: [
    "# Agent Memory：记忆系统与前沿论文",
    "",
    "> 模型没有状态。记忆系统是写入策略、组织方式、检索和遗忘三件事，简单的基线经常赢。",
    "",
    "## 核心判断",
    "",
    "写下来才算记住。做法见 [[claude-code|分层]]；评测方法还没有写成 [[记忆评测]]。`[[not a link]]`",
    "",
    "| 层 | 存什么 | 开销 |",
    "|---|---|---|",
    "| 文件 | MEMORY.md | 低 |",
    "| 语义检索 | 切块后的原文 | 中 |",
    "",
    "```",
    "memory/",
    "  MEMORY.md        # the index",
    "```",
    "",
  ].join("\n"),
  links: [
    { target: "claude-code", kind: "wikilink", path: "学习/claude-code.md" },
    { target: "记忆评测", kind: "wikilink" },
  ],
  linkedFrom: [
    { path: "学习/claude-code.md", name: "claude-code", title: "claude-code", excerpt: "七层记忆是这个思路的工业实现 [[agent-memory]]" },
    { path: "学习/README.md", name: "README", title: "学习", excerpt: "主题页索引 [[agent-memory]]" },
  ],
};

const plain = (entry: WikiEntry, text: string): WikiNote => ({
  path: entry.path,
  name: entry.name,
  title: entry.name,
  tags: [],
  text,
  links: [],
  linkedFrom: [],
});

let notes: WikiEntry[] = NOTES;
/** Whether RULES.md is gone since the list was read. */
let gone = false;
const log: string[] = [];
const calls = signal("calls");
const generation = signal(0);

const overrides: Record<string, unknown> = {
  listWikiNotes: async () => {
    log.push("list");
    return { notes };
  },
  readWikiNote: async (query: { path: string }) => {
    log.push(`read ${query.path}`);
    if (query.path === MEMORY.path) return MEMORY;
    const entry = notes.find((note) => note.path === query.path);
    if (entry === undefined || (gone && entry.path === "RULES.md")) throw new OperadApiError(404, `There is no note named ${entry?.name ?? query.path}`);
    return plain(entry, entry.path === "README.md" ? "Start at [[agent-memory]].\n" : `The note ${entry.name}.\n`);
  },
  findWikiNotes: async (query: { q: string }) => {
    log.push(`find ${query.q}`);
    if (query.q === "mem") {
      return {
        notes: [
          { path: "学习/agent-memory.md", name: "agent-memory", marks: [6, 7, 8] },
          { path: "学习/笔记/xMemory.md", name: "xMemory", marks: [1, 2, 3] },
        ],
      };
    }
    return { notes: notes.slice(0, 3).map((note) => ({ ...note, marks: [] })) };
  },
  searchWiki: async (query: { q: string }) => {
    log.push(`search ${query.q}`);
    if (query.q.toLowerCase() !== "top-5") return { notes: [] };
    return {
      notes: [
        { path: "学习/agent-memory.md", name: "agent-memory", title: MEMORY.title, snippet: "…只把 top-5 相关内容喂给主模型…" },
        { path: "学习/claude-code.md", name: "claude-code", title: "claude-code", snippet: "…检索只取 top-5，召回太多等于污染上下文…" },
        { path: "学习/笔记/xMemory.md", name: "xMemory", title: "xMemory", snippet: "…固定 top-k 相似度会返回冗余片段…" },
      ],
    };
  },
};

const client = new Proxy(
  {},
  {
    get: (_target, name) => {
      const answer = overrides[String(name)];
      if (typeof answer === "function") return answer;
      return async () => {
        throw new Error(`no ${String(name)} here`);
      };
    },
  },
) as OperadClient;

const control = (testID: string, label: string, onPress: () => void) => (
  <View testID={testID} onPress={onPress} focusable={false} class="h-6 px-2">
    <Text class="text-xs">{label}</Text>
  </View>
);

mount(() => (
  <Window id="main" title="wiki">
    <View class="flex-1 flex-col bg-ground">
      <View class="shrink-0 flex-row flex-wrap gap-2">
        {control("ctl:empty", "empty", () => {
          notes = [];
          generation.update((count) => count + 1);
        })}
        {control("ctl:zh", "zh", () => {
          setWordsLanguage("zh-Hans");
          generation.update((count) => count + 1);
        })}
        {control("ctl:gone", "gone", () => void (gone = true))}
        {control("ctl:count", "count", () => calls.set(`calls ${log.join(" | ")}`))}
        {control("ctl:zero", "zero", () => void (log.length = 0))}
      </View>
      <Text testID="calls">{() => calls()}</Text>
      <View class="flex-1 min-h-0 flex-row">
        {/* The room the sidebar takes in the app. */}
        <View class="w-[196px] shrink-0" />
        <View class="flex-1 min-w-0 min-h-0">
          {() => {
            generation();
            return <WikiPage client={client} />;
          }}
        </View>
      </View>
    </View>
  </Window>
));
