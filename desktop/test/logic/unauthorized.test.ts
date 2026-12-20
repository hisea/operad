// A 401 while paired reaches one callback; every other answer passes by.
import { expect, test } from "bun:test";
import { refusalMessage, unauthorizedFetch } from "../../src/logic/unauthorized";

const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("a 401 tells the callback the url and the server's message, and is returned whole", async () => {
  const seen: [string, string | undefined][] = [];
  const fetch = unauthorizedFetch(
    () => Promise.resolve(json(401, { message: "the token is not known" })),
    (url, message) => seen.push([url, message]),
  );
  const response = await fetch("http://s.example/v1/inbox", {});
  expect(response.status).toBe(401);
  expect((await response.json()) as unknown).toEqual({ message: "the token is not known" });
  expect(seen).toEqual([["http://s.example/v1/inbox", "the token is not known"]]);
});

test("other statuses and thrown errors do not reach the callback", async () => {
  const seen: string[] = [];
  const ok = unauthorizedFetch(() => Promise.resolve(json(200, {})), (url) => seen.push(url));
  const bad = unauthorizedFetch(() => Promise.resolve(json(500, {})), (url) => seen.push(url));
  const down = unauthorizedFetch(() => Promise.reject(new Error("offline")), (url) => seen.push(url));
  await ok("http://s.example/v1/a", {});
  await bad("http://s.example/v1/b", {});
  await expect(down("http://s.example/v1/c", {})).rejects.toThrow("offline");
  expect(seen).toEqual([]);
});

test("a refusal without a readable message gives none", async () => {
  expect(await refusalMessage(new Response("nope", { status: 401 }))).toBeUndefined();
  expect(await refusalMessage(json(401, { message: "" }))).toBeUndefined();
});
