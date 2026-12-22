/**
 * The two tools by which a bot, and a session that leads tasks, searches and reads the user manual
 * (`docs/user/`). They are tools and not a folder the bot is let into: a tool
 * works for every agent and at every access level with no question, and what it
 * reads is the manual of the server that runs. They only read.
 */

import { readManual, searchManual } from "../bots/index.ts";
import { schema, string, text, refusing, type ToolDefinition } from "./tools.ts";

export const MANUAL_TOOLS: readonly ToolDefinition[] = [
  {
    name: "search_manual",
    description:
      "Search the operad user manual: how the apps, bots, projects, tasks and the server work, and every setting with its type, default and allowed values. Returns the best lines, each with its page and line; read the page with read_manual.",
    inputSchema: schema({ query: string("The words to look for, such as a setting's name; a page must hold them all.") }, ["query"]),
    run: (args) => ({ results: refusing(() => searchManual(text(args.query))) }),
  },
  {
    name: "read_manual",
    description:
      "Read one page of the operad user manual. index.md lists every page. A long page is given in parts and says from which line to go on (next).",
    inputSchema: schema(
      {
        page: string("The page's name, such as bots.md."),
        from: { type: "number", description: "The first line to read, from 1; the start when left out." },
      },
      ["page"],
    ),
    run: (args) => refusing(() => readManual(text(args.page), typeof args.from === "number" ? args.from : 1)),
  },
];
