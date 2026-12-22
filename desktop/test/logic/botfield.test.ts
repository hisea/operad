import { expect, test } from "bun:test";
import type { Message } from "../../src/api/operad-api";
import {
  base64Of,
  chipLine,
  fieldEmpty,
  isFileTooLargeLine,
  focusAfterRemoval,
  MAX_FILE_BYTES,
  nameOfPasted,
  nameOfPath,
  outgoing,
  pathOfFileUrl,
  pictureTypeOfName,
  pictureUrl,
  readPicture,
  replyRuns,
  sizeText,
  tooLarge,
  turnStartIn,
  type Chip,
} from "../../src/logic/botfield";

test("when a turn began is kept by chat for a page opened again, until the turn ends or answers another message", () => {
  const view = (...ids: readonly string[]) => ({ messages: ids.map((id) => message(id, "person")), output: "", steps: [] });
  expect(turnStartIn("kept", view("m1"), undefined, null, 100)).toBe(100);
  expect(turnStartIn("kept", view("m1"), undefined, undefined, 700)).toBe(100);
  expect(turnStartIn("other", view("m1"), undefined, undefined, 700)).toBe(700);
  // Ended while the page was away and another message began a new turn.
  expect(turnStartIn("kept", view("m1", "m2"), undefined, undefined, 900)).toBe(900);
  // Seen to end: a later turn starts anew, even for the same message.
  expect(turnStartIn("kept", view("m1", "m2"), "m2", 900, 1_000)).toBeNull();
  expect(turnStartIn("kept", view("m1", "m2"), undefined, undefined, 1_100)).toBe(1_100);
});

test("no turn runs while its round waits for a place; its time begins when it has one, though the last message is the server's", () => {
  const last: Message = { ...message("m1", "person"), sender: { type: "server" } };
  const view = { messages: [last], output: "", steps: [] };
  expect(turnStartIn("placed", { ...view, waitsForPlace: true }, undefined, undefined, 100)).toBeNull();
  expect(turnStartIn("placed", { ...view, messages: [message("m1", "person")], waitsForPlace: true }, undefined, 100, 200)).toBeNull();
  expect(turnStartIn("placed", { ...view, gotPlace: true }, undefined, null, 700)).toBe(700);
});

const chip = (key: string, state: Chip["state"], extra: Partial<Chip> = {}): Chip => ({ key, name: `${key}.png`, size: 482 * 1024, picture: true, state, ...extra });
const message = (id: string, from: Message["from"]): Message => ({ id, from, text: "x", attachments: [], time: 1 });

test("a size is said in B, KB or MB: whole kilobytes, one decimal under 10 MB", () => {
  expect(sizeText(0)).toBe("0 B");
  expect(sizeText(1023)).toBe("1023 B");
  expect(sizeText(482 * 1024)).toBe("482 KB");
  expect(sizeText(1024 * 1024 - 1)).toBe("1.0 MB");
  expect(sizeText(1.2 * 1024 * 1024)).toBe("1.2 MB");
  expect(sizeText(25 * 1024 * 1024)).toBe("25 MB");
});

test("a file is too large past 25 MB, not at it", () => {
  expect(MAX_FILE_BYTES).toBe(25 * 1024 * 1024);
  expect(tooLarge(MAX_FILE_BYTES)).toBe(false);
  expect(tooLarge(MAX_FILE_BYTES + 1)).toBe(true);
});

test("the second line of a chip: the size, that it uploads, or why it cannot be sent", () => {
  expect(chipLine(chip("a", "ready"))).toBe("482 KB");
  expect(chipLine(chip("a", "uploading"))).toBe("uploading…");
  expect(chipLine(chip("a", "failed", { line: "Too large, 25 MB at most" }))).toBe("Too large, 25 MB at most");
  expect(chipLine(chip("a", "failed"))).toBe("failed");
});

test("a send takes the text and the files kept; nothing while a file uploads, while an input method composes, or with nothing to send", () => {
  expect(outgoing("  hi ", false, [])).toEqual({ text: "hi", uploads: [] });
  expect(outgoing("hi", false, [chip("a", "ready", { upload: "u1" }), chip("b", "failed")])).toEqual({ text: "hi", uploads: ["u1"] });
  expect(outgoing("", false, [chip("a", "ready", { upload: "u1" })])).toEqual({ uploads: ["u1"] });
  expect(outgoing("hi", false, [chip("a", "uploading")])).toBeUndefined();
  expect(outgoing("hi", true, [])).toBeUndefined();
  expect(outgoing(" ", false, [chip("a", "failed")])).toBeUndefined();
});

test("the field is empty with no text and no file that is on its way or kept; a failed file is only a line", () => {
  expect(fieldEmpty("", [])).toBe(true);
  expect(fieldEmpty("  ", [chip("a", "failed")])).toBe(true);
  expect(fieldEmpty("x", [])).toBe(false);
  expect(fieldEmpty("", [chip("a", "uploading")])).toBe(false);
  expect(fieldEmpty("", [chip("a", "ready", { upload: "u" })])).toBe(false);
});

test("a reply runs while the stream brings words or steps, or the person's message has no answer; a stop ends the one it was sent to", () => {
  const view = (messages: Message[], output = "", steps: unknown[] = []) => ({ messages, output, steps });
  expect(replyRuns(view([]), undefined)).toBe(false);
  expect(replyRuns(view([message("m1", "person")]), undefined)).toBe(true);
  expect(replyRuns(view([message("m1", "person"), message("m2", "agent")]), undefined)).toBe(false);
  expect(replyRuns(view([message("m1", "agent")], "Reading"), undefined)).toBe(true);
  expect(replyRuns(view([message("m1", "agent")], "", [{}]), undefined)).toBe(true);
  expect(replyRuns(view([message("m1", "person")]), "m1")).toBe(false);
  expect(replyRuns(view([message("m1", "person"), message("m3", "person")]), "m1")).toBe(true);
});

test("a file URL names a path; any other URL names none", () => {
  expect(pathOfFileUrl("file:///Users/me/a%20b.png")).toBe("/Users/me/a b.png");
  expect(pathOfFileUrl("file://localhost/tmp/x.log")).toBe("/tmp/x.log");
  expect(pathOfFileUrl("file:///C:/Users/me/x.txt")).toBe("C:/Users/me/x.txt");
  expect(pathOfFileUrl("https://example.com/a.png")).toBeUndefined();
  expect(pathOfFileUrl("file:///bad%zz")).toBeUndefined();
  expect(nameOfPath("/Users/me/a b.png")).toBe("a b.png");
  expect(nameOfPath("C:\\Users\\me\\x.txt")).toBe("x.txt");
});

test("a pasted picture with no name is named from its type", () => {
  expect(nameOfPasted("shot.png", "image/png")).toBe("shot.png");
  expect(nameOfPasted("", "image/jpeg")).toBe("image.jpeg");
  expect(nameOfPasted("", "image/svg+xml")).toBe("image.svg");
  expect(nameOfPasted("", "")).toBe("image.png");
});

test("bytes are base64, and only a picture's bytes are a picture's data URL", () => {
  const text = (value: string) => new TextEncoder().encode(value);
  expect(base64Of(text(""))).toBe("");
  expect(base64Of(text("f"))).toBe("Zg==");
  expect(base64Of(text("fo"))).toBe("Zm8=");
  expect(base64Of(text("foo"))).toBe("Zm9v");
  expect(base64Of(text("foobar"))).toBe("Zm9vYmFy");
  expect(pictureUrl(text("foo"), "image/png")).toBe("data:image/png;base64,Zm9v");
  expect(pictureUrl(text("foo"), "text/plain")).toBeUndefined();
  expect(pictureUrl(new Uint8Array(), "image/png")).toBeUndefined();
});

test("a file read from a path is a picture by the type its name says", () => {
  expect(pictureTypeOfName("Shot.PNG")).toBe("image/png");
  expect(pictureTypeOfName("a.b.jpeg")).toBe("image/jpeg");
  expect(pictureTypeOfName("steps.log")).toBe("");
  expect(pictureTypeOfName("png")).toBe("");
});

test("after a chip is removed the focus goes to the next, else the one before, else the text", () => {
  const chips = [chip("a", "ready"), chip("b", "ready"), chip("c", "ready")];
  expect(focusAfterRemoval(chips, "a")).toBe("b");
  expect(focusAfterRemoval(chips, "b")).toBe("c");
  expect(focusAfterRemoval(chips, "c")).toBe("b");
  expect(focusAfterRemoval([chip("a", "ready")], "a")).toBeUndefined();
  expect(focusAfterRemoval(chips, "z")).toBeUndefined();
});

test("only the server's line of a single file over 25 MB is the one of a file too large", () => {
  expect(isFileTooLargeLine("a file may be at most 25 MB")).toBe(true);
  expect(isFileTooLargeLine("a message may carry at most 10 files")).toBe(false);
  expect(isFileTooLargeLine("the files of a message may add up to at most 100 MB")).toBe(false);
});

test("a message's picture is read as a request is: a body that breaks or is aborted after the answer came, a refused request and a file that is no picture give none, and nothing rejects", async () => {
  const bytes = new Uint8Array([137, 80, 78, 71]);
  expect(await readPicture(async () => new Response(bytes), "image/png")).toBe(`data:image/png;base64,${base64Of(bytes)}`);
  const broken = new Response(
    new ReadableStream({
      pull: (controller) => {
        controller.error(new Error("the body broke"));
      },
    }),
  );
  expect(await readPicture(async () => broken, "image/png")).toBeUndefined();
  const aborting = new AbortController();
  const slow = new Response(
    new ReadableStream({
      pull: (controller) => {
        aborting.abort();
        controller.error(aborting.signal.reason);
      },
    }),
  );
  expect(await readPicture(async () => slow, "image/png")).toBeUndefined();
  expect(await readPicture(async () => Promise.reject(new Error("no such file")), "image/png")).toBeUndefined();
  expect(await readPicture(async () => new Response(bytes), "application/zip")).toBeUndefined();
});
