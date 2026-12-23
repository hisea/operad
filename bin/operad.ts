#!/usr/bin/env bun
// `operad node` runs on a worker node, which has no packages installed: it is
// loaded on its own, without the server's code.
const args = process.argv.slice(2);
if (args[0] === "node") {
  const { nodeMain } = await import("../src/cli/node.ts");
  process.exitCode = await nodeMain(args.slice(1));
} else {
  const { main } = await import("../src/cli/main.ts");
  process.exitCode = await main(args, process.env, { askModels: true });
}

export {};
