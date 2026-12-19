/**
 * The built-in tailnet node (ADR 0002 D1, connection): an embedded Tailscale
 * node that forwards the home's HTTP interface and MCP endpoint to the
 * tailnet, off by default and switched on in `$OPERAD_HOME/tailnet.json`.
 */

export * from "./binding.ts";
export * from "./ffi.ts";
export * from "./inbox.ts";
export * from "./native.ts";
export * from "./node.ts";
export * from "./proxy.ts";
export * from "./report.ts";
export * from "./runtime.ts";
export * from "./settings.ts";
export * from "./status.ts";
