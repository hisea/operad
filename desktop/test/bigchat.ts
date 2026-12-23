// A made chat of real size, for the measurements of how fast a chat opens and
// for the view tests of older messages: Markdown, code and tool steps in filler
// words only. No real project's text belongs here.
import type { Message, MessageItem } from "../src/api/operad-api";

const WORDS = ["amber", "basin", "cedar", "delta", "ember", "fjord", "grove", "harbor", "inlet", "juniper", "kettle", "lantern", "meadow", "nettle", "orchard", "pebble"];

/** `count` filler words, the same for the same seed. */
function words(count: number, seed: number): string {
  return Array.from({ length: count }, (_, index) => WORDS[(seed * 7 + index * 5 + (index >> 3)) % WORDS.length] ?? "").join(" ");
}

function code(seed: number, lines: number): string {
  const body = Array.from({ length: lines }, (_, index) => `  const ${WORDS[(seed + index) % WORDS.length]}${index} = read("${words(3, seed + index)}", ${index});`);
  return ["```ts", `export function step${seed}(read: (name: string, at: number) => number): void {`, ...body, "}", "```"].join("\n");
}

function reply(seed: number): { readonly text: string; readonly items: readonly MessageItem[] } {
  const first = [`## ${words(4, seed)}`, "", `${words(60, seed)} \`${words(1, seed)}\` **${words(3, seed + 1)}**.`, "", `- ${words(14, seed + 2)}`, `- ${words(12, seed + 3)}`, `- ${words(10, seed + 4)}`].join("\n");
  const second = [code(seed, 22), "", `${words(70, seed + 5)}.`, "", "| name | count |", "| --- | --- |", `| ${words(1, seed)} | 12 |`, `| ${words(1, seed + 1)} | 40 |`, "", `${words(50, seed + 6)}.`].join("\n");
  const items: MessageItem[] = [
    { kind: "thinking", text: words(40, seed) },
    { kind: "text", text: first },
    ...Array.from({ length: 6 }, (_, index): MessageItem => ({ kind: "tool", name: index < 3 ? "Read" : "Bash", summary: `${words(6, seed + index)}.ts`, result: index === 5 && seed % 9 === 0 ? "failed" : "ok" })),
    { kind: "text", text: second },
  ];
  return { text: `${first}\n\n${second}`, items };
}

/** `count` messages, oldest first: a person's, then the agent's reply, and so on. Ids are `m0`, `m1`, …. */
export function madeMessages(count: number): readonly Message[] {
  return Array.from({ length: count }, (_, at): Message => {
    const time = 1_700_000_000_000 + at * 60_000;
    if (at % 2 === 0) return { id: `m${at}`, from: "person", text: `${words(30, at)}?`, sender: { type: "person" }, attachments: [], time };
    return { id: `m${at}`, from: "agent", ...reply(at), attachments: [], time, tookMs: 42_000, tokens: 5_300 };
  });
}
