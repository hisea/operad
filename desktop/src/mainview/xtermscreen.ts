/** A terminal drawn by xterm.js, as the old operad-desktop app drew it, without WebGL, themes or font loading. */

import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { forwardInput, orderedOutput, type OpenScreen } from "./terminalscreen";

export const openXtermScreen: OpenScreen = async (box) => {
  const terminal = new Terminal({
    fontFamily: '"JetBrains Mono", ui-monospace, Menlo, monospace',
    fontSize: 13,
    cursorBlink: true,
    // A terminal without the keyboard draws no cursor, not xterm's hollow box.
    cursorInactiveStyle: "none",
    macOptionIsMeta: false,
    scrollback: 5000,
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(box);
  let observer: ResizeObserver | undefined;
  return {
    ...orderedOutput(terminal),
    fit: () => {
      const size = fit.proposeDimensions();
      return size !== undefined && size.cols >= 1 && size.rows >= 1 ? size : undefined;
    },
    onInput: (listener) => forwardInput(terminal, listener),
    onBoxChange: (listener) => {
      observer?.disconnect();
      observer = new ResizeObserver(() => listener());
      observer.observe(box);
    },
    focus: () => terminal.focus(),
    dispose: () => {
      observer?.disconnect();
      terminal.dispose();
    },
  };
};
