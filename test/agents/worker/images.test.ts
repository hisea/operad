import { afterAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  IMAGE_MEDIA_TYPES,
  imageInputsOf,
  parseImageInputs,
  readImage,
} from "../../../src/agents/worker/images.ts";
import { cleanupTempRoots, tempRoot } from "../../support.ts";

afterAll(cleanupTempRoots);

test("valid images are read and invalid shapes are refused with one message", () => {
  expect(parseImageInputs(undefined)).toEqual([]);
  expect(parseImageInputs([{ path: "/a.png", mediaType: "image/png" }])).toEqual([
    { path: "/a.png", mediaType: "image/png" },
  ]);
  for (const MediaType of IMAGE_MEDIA_TYPES) {
    expect(parseImageInputs([{ path: "/a", mediaType: MediaType }])).not.toBeTypeOf("string");
  }
  expect(parseImageInputs([{ path: "/a.pdf", mediaType: "application/pdf" }])).toContain(
    "images must be an array",
  );
  expect(parseImageInputs("x")).toContain("images must be an array");
  expect(imageInputsOf("x")).toEqual([]);
});

test("an image file is read as base64 with its media type", async () => {
  const root = await tempRoot();
  const file = join(root, "photo.png");
  writeFileSync(file, "PNGDATA");
  expect(await readImage({ path: file, mediaType: "image/png" })).toEqual({
    mediaType: "image/png",
    data: Buffer.from("PNGDATA").toString("base64"),
  });
});
