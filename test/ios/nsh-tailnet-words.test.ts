import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = join(
  import.meta.dir,
  "..",
  "..",
  "ios",
  "native",
  "nsh-tailnet",
  "src",
  "libtailscale.rs",
);

test("the tailnet module's error text is operad's approved D2 word without internal terms", () => {
  const text = readFileSync(source, "utf8");
  const textMatch = /pub const NOT_RUNNING: &str = "([^"]+)";/.exec(text)?.[1] ?? "";
  expect(textMatch).toBe("the tailnet node is not running");
  for (const forbidden of ["tailscale_", "drop_session", "loopback", "module", "adapter"]) {
    expect(textMatch).not.toContain(forbidden);
  }
});
