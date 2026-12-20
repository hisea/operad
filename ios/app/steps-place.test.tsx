// The place of the chat on the simulator (`nsh test steps-place.test.tsx --target ios`, under the simulator lock): the
// chat list is scrolled to the end and to its middle, another step is shown, the person comes back to Code, and the
// row in view and where it stands are measured, also when a message came meanwhile. The headless runner keeps a hidden
// view's place; this is the check that the device does too. The server is the stand-in, never a real one.
import { expect, open, test } from "nsh/test";
import { event, makeStandIn, routes, SERVER, TOKEN } from "./stand-in";
import { longChat, NOW, pairByHand, visibleRow } from "./steps-fixture";

async function forget(): Promise<void> {
  const check = await open("./sim-check.tsx", { network: {} });
  await check.press("id:forget");
  await check.waitUntil(() => check.texts().includes("keychain:removed") && check.texts().includes("storage:removed"), { timeout: 15000 });
  check.dispose();
}

for (const [where, drag] of [["at the end", 0], ["in the middle", 500]] as const) {
  for (const meanwhile of [false, true]) {
    test(`the place of the chat ${where} is kept across another step${meanwhile ? ", with a message that came meanwhile" : ""}`, async () => {
      await forget();
      const w = makeStandIn();
      longChat(w);
      w.chatStreams["chat-t1"] = {
        body: "",
        parts: meanwhile ? [{ delay: 1_000, body: event(6, { type: "message", message: { id: "m60", from: "agent", text: "Message number 60", attachments: [], time: NOW } }) }] : [],
      };
      const app = await open("./App.tsx", { network: routes(w) });
      try {
        if (!(await pairByHand(app, SERVER, TOKEN))) return;
        await app.press("id:row:task:t1");
        await app.waitFor("id:message:m59", { timeout: 20000 });
        if (drag !== 0) await app.drag("id:messages", { y: drag });
        const before = visibleRow(app);
        expect(before).toBeDefined();
        await app.press("id:step:check");
        await app.waitFor("id:link-log", { timeout: 20000 });
        await app.press("id:step:code");
        await app.waitFor("id:messages", { timeout: 20000 });
        // A hidden list can be asked nothing: no selector sees its rows. The message (sent a second after the stream opened, while
        // the other step is shown) is waited for here, said, before the place is measured; in the middle it is below the screen
        // and is waited for once the chat is scrolled there, below.
        if (meanwhile && drag === 0) {
          await app.waitFor("id:message:m60", { timeout: 20000 });
          expect(app.texts()).toContain("Message number 60");
        }
        const after = visibleRow(app);
        if (drag === 0) {
          expect(["m59", "m60"]).toContain(after?.id);
        } else {
          expect(before?.id).not.toBe("m59");
          expect(after?.id).toBe(before?.id);
          expect(Math.abs((after?.y ?? 0) - (before?.y ?? 0))).toBeLessThanOrEqual(1);
          // The new row is below the screen (the list makes only what is near): it is at the end, once the chat is scrolled there.
          if (meanwhile) {
            await app.drag("id:messages", { y: -4000 });
            await app.waitFor("id:message:m60", { timeout: 20000 });
            expect(app.texts()).toContain("Message number 60");
          }
        }
      } finally {
        app.dispose();
        await forget();
      }
    }, 240_000);
  }
}
