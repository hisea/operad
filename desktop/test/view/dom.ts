// A browser page for the window's tests (from the old app's testing.ts). The
// shell's tests never import this.
import { Window } from "happy-dom";

const page = new Window({ url: "http://localhost/" });
const globals: Record<string, unknown> = {
  window: page,
  document: page.document,
  navigator: page.navigator,
  HTMLElement: page.HTMLElement,
  Node: page.Node,
  MutationObserver: page.MutationObserver,
  getComputedStyle: page.getComputedStyle.bind(page),
};
for (const [key, value] of Object.entries(globals)) {
  Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
}

// Loaded after the page exists, so Testing Library's `screen` is bound to it.
const library = await import("@testing-library/react");
export const { fireEvent, screen, within, cleanup } = library;

/** Testing Library's render, outside act(): the tests wait for the page to change instead. */
export function render(...args: Parameters<typeof library.render>): ReturnType<typeof library.render> {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", false);
  return library.render(...args);
}

/**
 * Resolves with what `find` finds, looking at once and again after each
 * change to the page: it waits for the change, not for a time.
 */
export function appears<T>(find: () => T | null | undefined): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const look = (): void => {
      try {
        const found = find();
        if (found === null || found === undefined) return;
        observer.disconnect();
        resolve(found);
      } catch (error) {
        observer.disconnect();
        reject(error);
      }
    };
    const observer = new MutationObserver(() => look());
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    look();
  });
}

/** The element with this text, once the page has it. */
export function text(value: string | RegExp): Promise<HTMLElement> {
  return appears(() => screen.queryAllByText(value)[0]);
}

/** The button with this name, once the page has it and it can be pressed. */
export function button(name: string | RegExp, inside: HTMLElement = document.body): Promise<HTMLElement> {
  return appears(() =>
    library
      .within(inside)
      .queryAllByRole("button", { name })
      .find((found) => !found.hasAttribute("disabled")),
  );
}
