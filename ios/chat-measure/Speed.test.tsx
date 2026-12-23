// How long a made chat takes to open on the phone, printed, not asserted: run it
// by hand (in this folder, `nsh test`). No check runs it: a timing that waits for quiet frames has no end on a
// busy machine.
import { open, test, type StubRequest } from "nsh/test";
import { madeMessages } from "../../desktop/test/bigchat";
import { chat } from "../../desktop/test/fixtures";
import { partOf } from "../../desktop/test/partof";
import { SERVER } from "../app/stand-in";

const CHAT = `${SERVER}/v1/chats/chat-made`;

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
      platform: "ios",
      network: {
        [`GET ${CHAT}`]: read,
        [`GET ${CHAT}?*`]: read,
        [`GET ${CHAT}/events*`]: () => ({ body: "", open: true }),
      },
    });
    for (let run = 1; run <= 5; run += 1) {
      await app.press("id:open");
      await app.waitFor("id:result", { timeout: 60_000 });
      console.log(`SPEED ${count} run ${run} (${bytes} bytes read): ${app.texts().find((text) => text.startsWith("first message"))}`);
      await app.press("id:close");
    }
  });
}
