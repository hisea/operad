// A link in a message to a page of the apps: the table of addresses, the reading of one, what is refused, and the words
// that stand for a link that opens nothing.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { isAppLink, NAMED_ADDRESSES, PAGE_ADDRESSES, PHONE_SECTIONS, readAddress, withPageLinks } from "../../src/logic/applinks";
import { SECTIONS } from "../../src/logic/settingspage";

describe("the addresses", () => {
  test("Settings and each of its sections, the Inbox, the Wiki, a project and a bot", () => {
    expect(readAddress("operad://open/settings")).toEqual({ page: "settings" });
    expect(readAddress("operad://open/settings/agents")).toEqual({ page: "settings", section: "agents" });
    expect(readAddress("operad://open/settings/app-icon")).toEqual({ page: "settings", section: "appIcon" });
    expect(readAddress("operad://open/settings/worker-nodes")).toEqual({ page: "settings", section: "nodes" });
    expect(readAddress("operad://open/inbox")).toEqual({ page: "inbox" });
    expect(readAddress("operad://open/wiki")).toEqual({ page: "wiki" });
    expect(readAddress("operad://open/projects/operad")).toEqual({ page: "project", project: "operad" });
    expect(readAddress("operad://open/projects/my%20app")).toEqual({ page: "project", project: "my app" });
    expect(readAddress("operad://open/bots/ada")).toEqual({ page: "bot", bot: "ada" });
  });

  test("every section of Settings has an address", () => {
    const sections = Object.values(PAGE_ADDRESSES).flatMap((page) => (page.page === "settings" && page.section !== undefined ? [page.section] : []));
    expect(sections.toSorted()).toEqual([...SECTIONS].toSorted());
  });

  test("the phone's sections are some of them, and Agents is not one", () => {
    for (const section of PHONE_SECTIONS) expect(SECTIONS).toContain(section);
    expect(PHONE_SECTIONS).not.toContain("agents");
  });

  test("anything that is not exactly an address names no page", () => {
    for (const url of [
      "operad://open",
      "operad://open/",
      "operad://open/settings/",
      "operad://open/settings/nothing",
      "operad://open/settings/agents?add=claude",
      "operad://open/settings#agents",
      "operad://open/inbox/accept",
      "operad://open/wiki?search=secret",
      "operad://open/projects",
      "operad://open/projects/",
      "operad://open/projects/a/delete",
      "operad://open/projects/a?message=hello",
      "operad://open/projects/a#x",
      "operad://open/projects/%ZZ",
      "operad://open/bots/",
      "operad://open/bots/ada/send",
      "operad://open/tasks/261223-zyde",
      "operad://open/constructor",
      "OPERAD://open/inbox",
      "operad://send?text=hi",
      "https://example.com/operad://open/inbox",
      "operad://pair?url=x&token=y",
    ]) {
      expect([url, readAddress(url)]).toEqual([url, undefined]);
    }
  });

  test("an address of operad's own is one, the pairing link's is not", () => {
    expect(isAppLink("operad://open/inbox")).toBe(true);
    expect(isAppLink("operad://send?text=hi")).toBe(true);
    expect(isAppLink("Operad://open/inbox")).toBe(true);
    expect(isAppLink("operad://pair?url=x&token=y")).toBe(false);
    expect(isAppLink("https://example.com")).toBe(false);
  });

  test("the manual, which bots search, lists every address", () => {
    const manual = readFileSync(new URL("../../../docs/user/bots.md", import.meta.url), "utf8");
    for (const address of Object.keys(PAGE_ADDRESSES)) expect(manual).toContain(`\`${address}\``);
    for (const start of Object.keys(NAMED_ADDRESSES)) expect(manual).toContain(`\`${start}<id>\``);
  });
});

const text = (value: string) => ({ type: "text", text: value });
const link = (url: string, ...content: unknown[]) => ({ type: "link", url, content });
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });

describe("a link in a read document", () => {
  const onlyInbox = (page: { readonly page: string }): boolean => page.page === "inbox";

  test("stays when its page opens here, and is its words when it does not, wherever it stands", () => {
    const document = {
      blocks: [
        paragraph(text("a "), link("operad://open/inbox", text("Inbox")), link("operad://open/wiki", text("the "), { type: "strong", content: [text("Wiki")] })),
        { type: "list", items: [{ children: [paragraph({ type: "strong", content: [link("operad://open/nothing", text("gone"))] })] }] },
        { type: "table", head: [{ content: [link("operad://send?x=1", text("send"))] }], rows: [] },
      ],
    };
    // The words are not of the links' type, which the reading keeps: what comes back is compared as data.
    expect(withPageLinks<unknown>(document, onlyInbox)).toEqual({
      blocks: [
        paragraph(text("a "), link("operad://open/inbox", text("Inbox")), text("the "), { type: "strong", content: [text("Wiki")] }),
        { type: "list", items: [{ children: [paragraph({ type: "strong", content: [text("gone")] })] }] },
        { type: "table", head: [{ content: [text("send")] }], rows: [] },
      ],
    });
  });

  test("a web link and the pairing link stay, and a document with nothing to change is the same one", () => {
    const document = { blocks: [paragraph(link("https://example.com", text("site")), link("operad://pair?url=x&token=y", text("pair")), link("operad://open/inbox", text("Inbox")))] };
    expect(withPageLinks(document, onlyInbox)).toBe(document);
  });
});
