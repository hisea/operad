import { describe, expect, test } from "bun:test";
import { isPassingFailureMessage } from "../../src/agents/index.ts";

describe("passing agent failures", () => {
  test("network and service interruptions for the model pass", () => {
    for (const message of [
      "ECONNRESET: The socket connection was closed unexpectedly",
      "read ECONNREFUSED",
      "the socket connection was closed unexpectedly",
      "request timed out",
      "getaddrinfo ENOTFOUND api.example.test",
      "name lookup failed for api.example.test",
      "HTTP 500 internal server error",
      "API Error: 529 overloaded",
      "503 Service Unavailable",
      "server overloaded",
    ]) {
      expect(isPassingFailureMessage(message)).toBe(true);
    }
  });

  test("login, usage, settings, limits, empty runs and unknown failures do not pass", () => {
    for (const message of [
      "Authentication required",
      "Not logged in · Please run /login",
      "No API key found for openai",
      "429 Too Many Requests",
      "usage limit reached (five_hour)",
      "quota exceeded",
      "model gpt-nope not found",
      "unknown config option: reasoning_effort",
      "the agent hit its wall limit",
      "the session stalled",
      "the agent ended without an answer",
      "the model fell over",
      "",
    ]) {
      expect(isPassingFailureMessage(message)).toBe(false);
    }
  });
});
