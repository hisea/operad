// The settings page's logic: the sections of its list, a theme's swatch, and
// the line for a chosen theme that is not used.
import { hexOf, THEME_FILE_SUFFIX, type ResolvedTheme, type ThemeSet } from "./theme";
import { cleanLine, cleanName } from "./untrusted";
import { WORDS } from "./words";

/** The sections of the page's list, in order. Each step of the page adds its own. */
export const SECTIONS = ["language", "theme", "appIcon", "fonts", "notifications", "tailnet", "agents", "nodes", "editor"] as const;
export type Section = (typeof SECTIONS)[number];

/**
 * The sections the list shows: Tailnet only when the paired server has the tailnet routes,
 * Worker nodes only when a worker node has joined it, Notifications and App icon only on a Mac, Agents only when the
 * server tells their states (an older one does not), Editor only on a Mac.
 */
export function listedSections(tailnet: boolean, nodes = false, notifications = false, appIcon = false, agents = false, editor = false): readonly Section[] {
  return SECTIONS.filter((section) => (section !== "tailnet" || tailnet) && (section !== "nodes" || nodes) && (section !== "notifications" || notifications) && (section !== "appIcon" || appIcon) && (section !== "agents" || agents) && (section !== "editor" || editor));
}

/** The sections that depend on the server: whether it has each, and undefined while it has not been asked or has not answered. */
export interface ServerSections {
  readonly tailnet: boolean | undefined;
  readonly agents: boolean | undefined;
  readonly nodes: boolean | undefined;
}

/** The sections that depend on the app itself, which it knows at once. */
export interface AppSections {
  readonly notifications: boolean;
  readonly appIcon: boolean;
  readonly editor: boolean;
}

export type SectionPresence = "there" | "absent" | "unknown";

/**
 * Whether a section is in the list: what a link to it in a message and the settings page itself both go by. It is
 * unknown when the list depends on what the server has not told yet.
 */
export function sectionPresence(section: Section, server: ServerSections, app: AppSections): SectionPresence {
  const listed = (untold: boolean): boolean =>
    listedSections(server.tailnet ?? untold, server.nodes ?? untold, app.notifications, app.appIcon, server.agents ?? untold, app.editor).includes(section);
  if (listed(false)) return "there";
  return listed(true) ? "unknown" : "absent";
}

export const SECTION_WORDS: Readonly<Record<Section, string>> = {
  get language() {
    return WORDS.language;
  },
  get theme() {
    return WORDS.theme;
  },
  get appIcon() {
    return WORDS.appIcon;
  },
  get fonts() {
    return WORDS.fonts;
  },
  get notifications() {
    return WORDS.notifications;
  },
  get tailnet() {
    return WORDS.tailnet;
  },
  get agents() {
    return WORDS.agents;
  },
  get nodes() {
    return WORDS.workerNodes;
  },
  get editor() {
    return WORDS.editor;
  },
};

/** What a swatch draws, in its own theme's colours: its sheet, its ink and its accent. */
export interface Swatch {
  readonly id: string;
  /** The theme's own name (Light, Paper dark, or the file's `name`), else its id. */
  readonly name: string;
  readonly sheet: string;
  readonly ink: string;
  /** The accent bar: the theme's `step` colour, as the boards draw it. */
  readonly step: string;
}

/** A built-in theme's name in the language in use; any other name as it is. */
function builtInName(name: string): string {
  if (name === "Light") return WORDS.themeLight;
  if (name === "Dark") return WORDS.themeDark;
  if (name === "Paper") return WORDS.themePaper;
  return name === "Paper dark" ? WORDS.themePaperDark : name;
}

/**
 * One swatch for each theme, in the order given, shown by the theme's name. A
 * file with no name of its own inherits its base's name; when that name is
 * already shown by an earlier swatch, the file's id tells them apart.
 */
export function swatchesOf(themes: ReadonlyMap<string, ResolvedTheme>): readonly Swatch[] {
  const taken = new Set<string>();
  return [...themes.values()].map((theme) => {
    const own = builtInName(theme.name);
    const name = taken.has(own) ? theme.id : own;
    taken.add(name);
    return { id: theme.id, name, sheet: hexOf(theme.color.sheet), ink: hexOf(theme.color.ink), step: hexOf(theme.color.step) };
  });
}

/**
 * The line under a row whose chosen theme is not used: "Not used:" and the
 * reason, without the file name that starts the app's refusal line.
 */
export function notUsedLine(problem: string): string {
  // The refusal line may repeat what the file holds, so it is cleaned and capped before it is shown.
  const at = problem.indexOf(":");
  return WORDS.notUsed(cleanLine(at < 0 ? problem : problem.slice(at + 1))).trimEnd();
}

// One file of the `themes` folder, as the Theme files list shows it.
export interface FileRow {
  // The file's name as the folder has it: what Remove acts on.
  readonly file: string;
  // The file's name as it may be shown, cleaned and capped.
  readonly shown: string;
  // The theme's name (the file's own, cleaned), else its id.
  readonly name: string;
  // The file came from a VS Code theme.
  readonly vsCode: boolean;
  // Why the file is not used, as one cleaned line without the file's name.
  readonly problem?: string;
}

/** A row for each file of the folder: its theme's name, or why the file is refused. */
export function fileRows(
  read: { readonly names: readonly string[]; readonly fromVsCode: ReadonlySet<string> },
  set: ThemeSet,
): readonly FileRow[] {
  return read.names.map((file) => {
    const id = file.slice(0, -THEME_FILE_SUFFIX.length);
    const line = set.refused.find((one) => one.startsWith(`${file}: `));
    const base = { file, shown: cleanName(file), vsCode: read.fromVsCode.has(file) };
    // A file whose name is all characters that are never shown has nothing but what is shown of the file itself.
    const stem = cleanName(id) || base.shown;
    if (line !== undefined) return { ...base, name: stem, problem: cleanLine(line.slice(file.length + 2)) };
    return { ...base, name: set.themes.get(id)?.name ?? stem };
  });
}
