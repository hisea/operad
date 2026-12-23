// `nsh test` builds a headless runner with the module; its calls are stood in,
// as a headless run shows no panel.
import { expect, open, test } from "nsh/test";

test("the installed ids and the chosen app reach the app, and a refusal does", async () => {
  const asked: string[][] = [];
  let choices = 0;
  const app = await open("./App.tsx", {
    modules: {
      "nsh-apps": {
        "Apps.installed": (ids: string[]) => {
          asked.push(ids);
          return ["dev.zed.Zed"];
        },
        "Apps.choose": () => {
          choices += 1;
          if (choices > 1) throw new Error("what was chosen is not an app");
          return ["com.example.edit", "Edit"];
        },
      },
    },
  });
  await app.press("Ask");
  await app.waitFor("text:installed: dev.zed.Zed");
  expect(asked).toEqual([["dev.zed.Zed", "com.apple.dt.Xcode"]]);
  await app.press("Choose");
  await app.waitFor("text:chosen: com.example.edit,Edit");
  await app.press("Choose");
  await app.waitUntil(() => app.texts().some((text) => text.startsWith("refused:") && text.includes("not an app")));
});
