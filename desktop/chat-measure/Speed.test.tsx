// How long a made chat takes to open, printed, not asserted: run it by hand
// (in this folder, `nsh test`, or with `--target macos --headless` for the real
// host). No check runs it.
import { open, test, type StubRequest } from "nsh/test";
import { madeMessages } from "../test/bigchat";
import { chat } from "../test/fixtures";
import { partOf } from "../test/partof";

const CHAT = "http://127.0.0.1:8766/v1/chats/chat-made";

for (const count of [30, 300]) {
  test(`opening a chat of ${count} messages`, async () => {
    const made = chat({ id: "chat-made", messages: madeMessages(count) });
    let bytes = 0;
    const read = (request: StubRequest) => {
      const answer = partOf(made, request);
      bytes = String(answer.body).length;
      return answer;
    };
    const app = await open("./App.tsx", {
      platform: "macos",
      width: 1100,
      height: 800,
      network: {
        [`GET ${CHAT}`]: read,
        [`GET ${CHAT}?*`]: read,
        [`GET ${CHAT}/events*`]: () => ({ body: "", open: true }),
      },
    });
    for (let run = 1; run <= 5; run += 1) {
      await app.press("id:open");
      await app.waitFor("id:result", { timeout: 60_000 });
      const line = app.texts().find((text) => text.startsWith("first message"));
      console.log(`SPEED ${count} run ${run} (${bytes} bytes read): ${line}`);
      await app.press("id:close");
    }
  });
}

test("a press that shows one line, timed the same way", async () => {
  const app = await open("./App.tsx", { platform: "macos", width: 1100, height: 800 });
  for (let run = 1; run <= 4; run += 1) {
    await app.press("id:blank");
    await app.waitFor("id:result", { timeout: 60_000 });
    console.log(`SPEED blank ${run}: ${app.texts().find((text) => text.startsWith("first message"))}`);
    await app.press("id:close");
  }
});
