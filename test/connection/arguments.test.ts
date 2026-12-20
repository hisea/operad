import { describe, expect, test } from "bun:test";
import { InvalidToolArguments, validateArguments, type InputSchema } from "../../src/connection/arguments.ts";

const schema: InputSchema = {
  type: "object",
  properties: {
    files: {
      type: "array",
      description: "files",
      items: {
        type: "object",
        properties: {
          path: { type: "string", description: "where" },
          content: { type: "string", description: "what" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  required: ["files"],
  additionalProperties: false,
};

function refusal(value: unknown): string {
  try {
    validateArguments(schema, value);
  } catch (error) {
    if (error instanceof InvalidToolArguments) return error.message;
    throw error;
  }
  return "";
}

describe("an argument that is a list of objects", () => {
  test("accepts objects with every named property as a text", () => {
    expect(refusal({ files: [{ path: "a.md", content: "x" }] })).toBe("");
  });

  test("refuses a field the object does not declare", () => {
    expect(refusal({ files: [{ path: "a.md", content: "x", mode: "0777" }] })).toBe('unknown argument "files[0].mode"');
  });

  test("refuses an object missing a required field", () => {
    expect(refusal({ files: [{ path: "a.md" }] })).toBe('missing required argument "files[0].content"');
  });

  test("refuses a value that is not a text", () => {
    expect(refusal({ files: [{ path: "a.md", content: 3 }] })).toBe('argument "files[0].content" must be a string');
    expect(refusal({ files: [{ path: "a.md", content: null }] })).toBe('argument "files[0].content" must be a string');
  });

  test("refuses an item that is not an object", () => {
    expect(refusal({ files: ["a.md"] })).toBe('argument "files[0]" must be an object');
  });
});
