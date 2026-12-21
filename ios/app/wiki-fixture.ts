// The wiki the phone's tests read on the stand-in (./stand-in.ts): seven notes in folders, one of which links to a
// note nobody wrote, and what "top-5" and "mem" find.
import type { StandIn } from "./stand-in";

export const MEMORY = "学习/agent-memory.md";
export const TITLE = "Agent Memory：记忆系统与前沿论文";

const entry = (path: string): { path: string; name: string } => ({ path, name: path.split("/").pop()?.replace(/\.md$/, "") ?? path });

const plain = (path: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...entry(path),
  title: entry(path).name,
  tags: [],
  text,
  links: [],
  linkedFrom: [],
  ...extra,
});

export function withWiki(w: StandIn): void {
  w.wiki.notes = ["README.md", "RULES.md", "tools/git.md", "学习/README.md", MEMORY, "学习/claude-code.md", "学习/笔记/xMemory.md"].map(entry);
  for (const note of w.wiki.notes) w.wiki.details[note.path] = plain(note.path, `The note ${note.path}.\n`);
  w.wiki.details[MEMORY] = plain(
    MEMORY,
    [
      `# ${TITLE}`,
      "",
      "> 模型没有状态。简单的基线经常赢。",
      "",
      "## 核心判断",
      "",
      "写下来才算记住。分层的做法见 [[claude-code|分层]]，评测方法还没有写成 [[记忆评测]]，另见 [the site](https://example.com/memory)。",
      "",
      "- 写入策略",
      "- 检索和遗忘",
      "",
      "| 层 | 存什么 | 开销 |",
      "|---|---|---|",
      "| 文件 | MEMORY.md | 低 |",
      "| 语义检索 | 切块后的原文 | 中 |",
      "| 知识图谱 | 实体和关系 | 高 |",
      "",
      "```",
      "memory/",
      "  MEMORY.md      # the index",
      "  topics/tea.md  # one fact a file",
      "```",
      "",
    ].join("\n"),
    {
      title: TITLE,
      tags: ["agent"],
      links: [
        { target: "claude-code", kind: "wikilink", path: "学习/claude-code.md" },
        { target: "记忆评测", kind: "wikilink" },
      ],
      linkedFrom: [
        { path: "学习/claude-code.md", name: "claude-code", title: "claude-code", excerpt: "七层记忆是这个思路的工业实现" },
        { path: "学习/README.md", name: "README", title: "学习", excerpt: "主题页索引" },
      ],
    },
  );
  const hit = (path: string, snippet: string): Record<string, unknown> => ({ ...entry(path), title: entry(path).name, snippet });
  w.wiki.hits["top-5"] = [
    hit(MEMORY, "…只把 top-5 相关内容喂给主模型…"),
    hit("学习/claude-code.md", "…检索只取 top-5，召回太多等于污染上下文…"),
    hit("学习/笔记/xMemory.md", "…固定 top-k 相似度会返回冗余片段…"),
  ];
  w.wiki.found["mem"] = [
    { ...entry(MEMORY), marks: [6, 7, 8] },
    { ...entry("学习/笔记/xMemory.md"), marks: [1, 2, 3] },
  ];
}
