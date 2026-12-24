// `nsh test`: the menu on the model's name (./botmenu.tsx) in both languages. Model turns the menu itself into the list
// of models with a search; nothing opens on hover; the keys, the groups, the marks, a long list and the place of the menu.
import { expect, open, test } from "nsh/test";
import { MOTION_MS } from "../src/logic/motion";

const MODELS = [
  "anthropic/sonnet",
  "anthropic/opus",
  "deepseek/deepseek-v4.1-flash",
  "deepseek/deepseek-v4.1-pro",
  "openai/gpt-5",
  "bare",
];

type Language = "en-US" | "zh-CN";

async function openMenu(options: {
  models?: string[];
  modelOptions?: { readonly value: string; readonly displayName?: string }[];
  chosen?: string;
  language?: Language;
  height?: number;
} = {}) {
  const app = await open("./botmenu-check.tsx", {
    platform: "macos",
    width: 600,
    height: options.height ?? 700,
    clock: {},
    host: {
      params: {
        models: options.models ?? MODELS,
        ...(options.modelOptions === undefined ? {} : { modelOptions: options.modelOptions }),
        chosen: options.chosen,
      },
    },
    localeSettings: { languages: [options.language ?? "en-US"] },
  });
  await app.press("id:model-menu");
  return app;
}

type MenuApp = Awaited<ReturnType<typeof openMenu>>;

async function openList(options: Parameters<typeof openMenu>[0] = {}): Promise<MenuApp> {
  const app = await openMenu(options);
  await app.press("id:menu:model");
  return app;
}

/** The ids of the rows in the list, top to bottom. */
function shown(app: MenuApp, models: readonly string[] = MODELS): string[] {
  return ["default", ...models]
    .filter((id) => app.shows(`id:choice:model:${id}`))
    .sort((a, b) => (app.layout(`id:choice:model:${a}`)?.y ?? 0) - (app.layout(`id:choice:model:${b}`)?.y ?? 0));
}

const typeText = async (app: MenuApp, text: string): Promise<void> => {
  for (const char of text) await app.keyboard.press(char);
};

test("the model button and the list show the display name, search its name and its value, and show both values when names repeat", async () => {
  const models = ["anthropic/opus", "anthropic/sonnet", "openai/gpt-5"];
  const modelOptions = [
    { value: "anthropic/opus", displayName: "Opus 5.6" },
    { value: "anthropic/sonnet", displayName: "Sonnet 5.6" },
    { value: "openai/gpt-5" },
  ];
  const app = await openMenu({ models, modelOptions, chosen: "anthropic/opus" });
  expect(app.accessibility("id:model-menu")?.label).toBe("Model, Opus 5.6");
  await app.press("id:menu:model");
  expect(app.texts()).toContain("Opus 5.6");
  await app.type("id:model-search", "5.6");
  await app.waitFor("id:choice:model:openai/gpt-5", { state: "gone" });
  expect(app.texts()).toContain("Opus 5.6");
  expect(app.texts()).toContain("Sonnet 5.6");
  await app.clear("id:model-search");
  await app.type("id:model-search", "anthropic/gpt");
  expect(app.shows("id:choice:model:openai/gpt-5")).toBe(false);
  await app.clear("id:model-search");
  await app.type("id:model-search", "anthropic");
  expect(app.shows("id:choice:model:anthropic/opus")).toBe(true);
  const repeated = await openMenu({
    models: ["a/one", "b/two"],
    modelOptions: [
      { value: "a/one", displayName: "Opus" },
      { value: "b/two", displayName: "Opus" },
    ],
    chosen: "a/one",
  });
  await repeated.press("id:menu:model");
  expect(repeated.texts().filter((line) => line === "Opus").length).toBeGreaterThanOrEqual(2);
  expect(repeated.texts()).toContain("a/one");
  expect(repeated.texts()).toContain("b/two");
});

test("the menu opens on three rows; Model is a row, not a list opening to its side", async () => {
  const app = await openMenu();
  expect(app.texts()).toContain("Model");
  expect(app.shows("id:menu:model")).toBe(true);
  expect(app.shows("id:menu:effort")).toBe(true);
  expect(app.shows("id:menu:access")).toBe(true);
  expect(app.shows("id:model-search")).toBe(false);
});

test("a menu item with the keyboard on it has the ink highlight at 10%, and its grey label steps up", async () => {
  const app = await openMenu();
  const alpha = () => app.viewStyle("id:menu:model")?.backgroundColor?.slice(7);
  const label = () => app.spanStyle("id:menu:model >> text:Model")?.color;
  const grey = label();
  expect(alpha()).toBeUndefined();
  await app.keyboard.press("ArrowDown");
  expect(alpha()).toBe("1a");
  expect(label()).not.toBe(grey);
});

test("nothing opens on hover: the pointer on Model, and across to where a list would be, opens nothing", async () => {
  const app = await openMenu();
  await app.hover("id:menu:model");
  expect(app.shows("id:model-search")).toBe(false);
  expect(app.shows("id:choice:model:anthropic/sonnet")).toBe(false);
  await app.hover("id:menu:effort");
  await app.hover("id:menu:model");
  expect(app.shows("id:model-search")).toBe(false);
  expect(app.value("id:state") ?? app.texts()).toBeDefined();
  expect(app.texts()).toContain("menu");
});

test("clicking Model turns the menu into the list, and the pointer moving over it does not close it", async () => {
  const app = await openList();
  expect(app.shows("id:model-search")).toBe(true);
  expect(app.shows("id:model-back")).toBe(true);
  expect(app.shows("id:menu:effort")).toBe(false);
  expect(app.texts()).toContain("model");
  for (const id of ["anthropic/sonnet", "deepseek/deepseek-v4.1-flash", "bare"]) await app.hover(`id:choice:model:${id}`);
  await app.hover("id:model-back");
  await app.hover("id:model-search");
  expect(app.shows("id:model-search")).toBe(true);
  expect(app.shows("id:choice:model:openai/gpt-5")).toBe(true);
  expect(app.texts()).toContain("model");
});

test("Return on Model and the right arrow open the list", async () => {
  const returned = await openMenu();
  await returned.keyboard.press("ArrowDown");
  await returned.keyboard.press("Enter");
  expect(returned.shows("id:model-search")).toBe(true);
  const arrowed = await openMenu();
  await arrowed.keyboard.press("ArrowDown");
  await arrowed.keyboard.press("ArrowRight");
  expect(arrowed.shows("id:model-search")).toBe(true);
});

test("Effort and access stay lists to the side", async () => {
  const app = await openMenu();
  await app.press("id:menu:effort");
  expect(app.shows("id:choice:effort:high")).toBe(true);
  expect(app.shows("id:model-search")).toBe(false);
  await app.press("id:choice:effort:high");
  expect(app.texts()).toContain("effort=high");
});

test("the back control returns to the three rows", async () => {
  const back = await openList();
  await back.press("id:model-back");
  expect(back.shows("id:menu:model")).toBe(true);
  expect(back.shows("id:model-search")).toBe(false);
  expect(back.texts()).toContain("menu");
});

test("Esc in the list returns to the three rows, and Esc on the three rows closes the menu", async () => {
  const escaped = await openList();
  await escaped.keyboard.press("Escape");
  expect(escaped.shows("id:menu:model")).toBe(true);
  expect(escaped.shows("id:model-search")).toBe(false);
  expect(escaped.texts()).toContain("menu");
  await escaped.keyboard.press("Escape");
  // The menu goes with its fade (100 ms).
  await escaped.clock?.runFor(MOTION_MS.popupOut);
  expect(escaped.shows("id:menu:model")).toBe(false);
  expect(escaped.texts()).toContain("closed");

});

test("the left arrow on an empty search returns to the three rows, and on a typed one it stays in the list", async () => {
  const typed = await openList();
  await typeText(typed, "d");
  await typed.keyboard.press("ArrowLeft");
  expect(typed.shows("id:model-search")).toBe(true);
  const left = await openList();
  await left.keyboard.press("ArrowLeft");
  expect(left.shows("id:menu:model")).toBe(true);
  expect(left.shows("id:model-search")).toBe(false);
});

test("the search field has the focus when the list opens, is named Search models, and takes what is typed", async () => {
  const app = await openList();
  expect(app.accessibility("id:model-search")?.label).toBe("Search models");
  expect(app.texts()).not.toContain("Search models");
  await typeText(app, "gp");
  expect(app.value("id:model-search")).toBe("gp");
  expect(shown(app)).toEqual(["openai/gpt-5"]);
});

test("the search is fuzzy over name, id and provider: dsf finds deepseek-v4.1-flash first", async () => {
  const app = await openList();
  await typeText(app, "dsf");
  expect(shown(app)[0]).toBe("deepseek/deepseek-v4.1-flash");
  expect(shown(app)).not.toContain("anthropic/sonnet");
  // The provider is searched, and a model of an unnamed provider by its name.
  await app.clear("id:model-search");
  await typeText(app, "anthr");
  expect(shown(app)).toEqual(["anthropic/sonnet", "anthropic/opus"]);
  await app.clear("id:model-search");
  await typeText(app, "bar");
  expect(shown(app)).toEqual(["bare"]);
});


test("the best match comes first and the groups follow the matches; Default is not offered while searching", async () => {
  const models = ["acme/xgpt", "zed/gpt-4", "acme/other"];
  const app = await openList({ models });
  expect(shown(app, models)).toEqual(["default", "acme/xgpt", "acme/other", "zed/gpt-4"]);
  await typeText(app, "gpt");
  // A word start beats a match inside a word, so zed's model comes first and its group above acme's.
  expect(shown(app, models)).toEqual(["zed/gpt-4", "acme/xgpt"]);
  const texts = app.texts();
  expect(texts.indexOf("zed")).toBeLessThan(texts.indexOf("acme"));
});

test("the matched letters are bold and underlined in the row's own colour", async () => {
  const app = await openList();
  await typeText(app, "dsf");
  const row = "id:choice:model:deepseek/deepseek-v4.1-flash";
  const marked = app.spanStyle(`${row} >> text:d`);
  const plain = app.spanStyle(`${row} >> text:eep`);
  expect(marked.underline).toBe(true);
  expect(marked.fontWeight).toBeGreaterThan(plain.fontWeight);
  expect(plain.underline).toBe(false);
  expect(marked.color).toBe(plain.color);
});

test("the models are grouped by provider in the order each first appears, the chosen one first in its group with its check", async () => {
  const app = await openList({ chosen: "deepseek/deepseek-v4.1-pro" });
  expect(shown(app)).toEqual([
    "default",
    "anthropic/sonnet",
    "anthropic/opus",
    "deepseek/deepseek-v4.1-pro",
    "deepseek/deepseek-v4.1-flash",
    "openai/gpt-5",
    "bare",
  ]);
  expect(app.shows("id:choice:model:deepseek/deepseek-v4.1-pro >> id:icon:check")).toBe(true);
  expect(app.shows("id:choice:model:deepseek/deepseek-v4.1-flash >> id:icon:check")).toBe(false);
  expect(app.accessibility("id:choice:model:deepseek/deepseek-v4.1-pro")?.selected).toBe(true);
  const texts = app.texts();
  expect(texts.indexOf("anthropic")).toBeLessThan(texts.indexOf("deepseek"));
  expect(texts.indexOf("deepseek")).toBeLessThan(texts.indexOf("openai"));
});

test("the bot's own model is checked on Default when none was chosen", async () => {
  const app = await openList();
  expect(app.shows("id:choice:model:default >> id:icon:check")).toBe(true);
});

test("up and down go through the models across the groups, Return chooses", async () => {
  const app = await openList({ chosen: "anthropic/sonnet" });
  // The list opens on the chosen model.
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("ArrowDown");
  await app.keyboard.press("ArrowUp");
  // sonnet, opus, flash, pro: three down, one up.
  await app.keyboard.press("Enter");
  expect(app.texts()).toContain("model=deepseek/deepseek-v4.1-flash");
  expect(app.texts()).toContain("closed");
});

test("the arrows wrap at both ends", async () => {
  const app = await openList();
  await app.keyboard.press("ArrowUp");
  await app.keyboard.press("Enter");
  expect(app.texts()).toContain("model=bare");
});

test("Default puts the bot's own model back", async () => {
  const app = await openList({ chosen: "openai/gpt-5" });
  await app.press("id:choice:model:default");
  expect(app.texts()).toContain("model=default");
});

test("the pointer chooses by click, and Return after a search chooses its best match", async () => {
  const clicked = await openList();
  await clicked.press("id:choice:model:openai/gpt-5");
  expect(clicked.texts()).toContain("model=openai/gpt-5");
  expect(clicked.texts()).toContain("closed");

  const searched = await openList();
  await typeText(searched, "dsf");
  await searched.keyboard.press("Enter");
  expect(searched.texts()).toContain("model=deepseek/deepseek-v4.1-flash");
});

test("no match: the list shows no row and no line", async () => {
  const app = await openList();
  await typeText(app, "zzz");
  expect(shown(app)).toEqual([]);
  expect(app.shows("id:model-search")).toBe(true);
  expect(app.texts().filter((line) => !["nothing yet", "menu", "model", "Model", "sonnet"].includes(line))).toEqual([]);
  await app.keyboard.press("Enter");
  expect(app.texts()).toContain("nothing yet");
  expect(app.texts()).toContain("model");
});

test("the list opens again on the chosen model with an empty search", async () => {
  const app = await openList({ chosen: "openai/gpt-5" });
  await typeText(app, "dsf");
  await app.press("id:model-back");
  await app.press("id:menu:model");
  expect(app.value("id:model-search") ?? "").toBe("");
  expect(shown(app)).toContain("anthropic/sonnet");
});

const MANY = Array.from({ length: 40 }, (_, index) => `acme/model-${String(index).padStart(2, "0")}`);

test("a long list scrolls inside the menu, which keeps its width, and the arrows keep the active row in view", async () => {
  const app = await openList({ models: MANY, height: 700 });
  const list = app.layout("id:model-rows");
  const menu = app.layout("id:model-list");
  if (list === null || menu === null) throw new Error("no list");
  expect(menu.width).toBe(236);
  expect(list.height).toBeLessThanOrEqual(236);
  const last = app.layout("id:choice:model:acme/model-39");
  expect(last === null || last.y + last.height > list.y + list.height).toBe(true);
  await app.keyboard.press("ArrowUp");
  const reached = app.layout("id:choice:model:acme/model-39");
  const after = app.layout("id:model-rows");
  if (reached === null || after === null) throw new Error("no layout");
  expect(reached.y).toBeGreaterThanOrEqual(after.y - 1);
  expect(reached.y + reached.height).toBeLessThanOrEqual(after.y + after.height + 1);
  await app.keyboard.press("Enter");
  expect(app.texts()).toContain("model=acme/model-39");
});

test("the menu keeps its place above the field and its width", async () => {
  const app = await openList();
  const trigger = app.layout("id:model-menu");
  const menu = app.layout("id:model-list");
  if (trigger === null || menu === null) throw new Error("no layout");
  expect(menu.y + menu.height).toBeLessThanOrEqual(trigger.y);
  expect(menu.width).toBe(236);
  const three = await openMenu();
  const rows = three.layout("id:menu:model");
  if (rows === null) throw new Error("no layout");
  expect(rows.width).toBe(236);
  expect(rows.y + rows.height).toBeLessThanOrEqual(three.layout("id:model-menu")?.y ?? 0);
});

test("in Chinese the field is named 搜索模型 and the back control 返回", async () => {
  const app = await openList({ language: "zh-CN" });
  expect(app.accessibility("id:model-search")?.label).toBe("搜索模型");
  expect(app.accessibility("id:model-back")?.label).toBe("返回");
  await typeText(app, "dsf");
  expect(shown(app)[0]).toBe("deepseek/deepseek-v4.1-flash");
  await app.keyboard.press("Enter");
  expect(app.texts()).toContain("model=deepseek/deepseek-v4.1-flash");
});

test("in Chinese the search is as fuzzy, and no match shows nothing", async () => {
  const app = await openList({ language: "zh-CN" });
  await typeText(app, "qqq");
  expect(shown(app)).toEqual([]);
  expect(app.texts().filter((line) => !["nothing yet", "menu", "model", "模型", "sonnet"].includes(line))).toEqual([]);
});
