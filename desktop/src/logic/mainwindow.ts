// Closing the main window on macOS: the app stays in the Dock and the menu bar and still follows the inbox, so the
// window is hidden and not closed, and the Dock, the menu bar or a notification brings it back as it was.

/** The parts of nsh's `WindowRef` that hiding needs. */
export interface HidableWindow {
  state(): { readonly mode: string } | null;
  hide(): void;
  setMode(mode: "normal"): void;
  on(event: "modeChange", listener: (event: { readonly mode: string }) => void): () => void;
}

/** Hides the window; one in full screen leaves that first, as hiding it there would leave its empty space. */
export function hideWindow(window: HidableWindow): void {
  if (window.state()?.mode !== "fullScreen") {
    window.hide();
    return;
  }
  const stop = window.on("modeChange", ({ mode }) => {
    if (mode === "fullScreen") return;
    stop();
    window.hide();
  });
  window.setMode("normal");
}
