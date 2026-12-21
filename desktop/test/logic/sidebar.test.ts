import { describe, expect, test } from "bun:test";
import { readFileSync } from "fs";
import { join } from "path";
import {
  initialSidebarState,
  projectInitial,
  railItemLabel,
  sidebarClosed,
  sidebarToggleLabel,
  SidebarLoad,
  SIDEBAR_OPEN_PADDING_X,
  SIDEBAR_RAIL_WIDTH,
  TITLE_BAR_HEIGHT,
  TITLE_ROW_PADDING_X,
  toggleSidebar,
  trafficLightsOffset,
  TRAFFIC_LIGHT_HEIGHT,
  TRAFFIC_LIGHTS_WIDTH,
  windowTitleBar,
} from "../../src/logic/sidebar";
import { GLASS_PERCENT, sidebarLook, TRANSPARENCY_DEFAULT } from "../../src/logic/sidebarglass";

const DESKTOP = join(import.meta.dir, "..", "..");

describe("sidebar state", () => {
  test("follows the remembered choice on a wide window and persists toggles", () => {
    const open = initialSidebarState(false);
    expect(sidebarClosed(open, false)).toBe(false);
    expect(sidebarToggleLabel(false)).toBe("Hide sidebar");

    const closed = toggleSidebar(open, false);
    expect(closed.persist).toBe(true);
    expect(sidebarClosed(closed.state, false)).toBe(true);
    expect(sidebarToggleLabel(true)).toBe("Show sidebar");

    const reopened = toggleSidebar(closed.state, false);
    expect(reopened.persist).toBe(false);
    expect(sidebarClosed(reopened.state, false)).toBe(false);
  });

  test("starts closed on a narrow window and toggles temporarily without persisting", () => {
    const savedOpen = initialSidebarState(false);
    expect(sidebarClosed(savedOpen, true)).toBe(true);

    const openedInNarrow = toggleSidebar(savedOpen, true);
    expect(openedInNarrow.persist).toBeUndefined();
    expect(openedInNarrow.state.savedClosed).toBe(false);
    expect(sidebarClosed(openedInNarrow.state, true)).toBe(false);

    const closedAgain = toggleSidebar(openedInNarrow.state, true);
    expect(closedAgain.persist).toBeUndefined();
    expect(sidebarClosed(closedAgain.state, true)).toBe(true);

    // Leaving narrow keeps the saved wide-window choice intact.
    expect(sidebarClosed(initialSidebarState(true), false)).toBe(true);
    expect(sidebarClosed(initialSidebarState(false), false)).toBe(false);
  });

  test("a late settings read keeps the saved choice after a temporary narrow toggle, not after a saved toggle", async () => {
    const narrowLoad = new SidebarLoad();
    let finishNarrowRead: (closed: boolean) => void = () => undefined;
    const narrowRead = new Promise<boolean>((resolve) => {
      finishNarrowRead = resolve;
    });
    let narrowLoaded: boolean | undefined;
    const narrowLoading = (async () => {
      narrowLoaded = narrowLoad.loaded(await narrowRead);
    })();
    const temporary = toggleSidebar(initialSidebarState(false), true);
    expect(temporary.persist).toBeUndefined();
    narrowLoad.toggle(temporary);
    finishNarrowRead(true);
    await narrowLoading;
    expect(narrowLoaded).toBe(true);

    const savedLoad = new SidebarLoad();
    let finishSavedRead: (closed: boolean) => void = () => undefined;
    const savedRead = new Promise<boolean>((resolve) => {
      finishSavedRead = resolve;
    });
    let savedLoaded: boolean | undefined;
    const savedLoading = (async () => {
      savedLoaded = savedLoad.loaded(await savedRead);
    })();
    const saved = toggleSidebar(initialSidebarState(false), false);
    expect(saved.persist).toBe(true);
    savedLoad.toggle(saved);
    finishSavedRead(false);
    await savedLoading;
    expect(savedLoaded).toBeUndefined();
  });

  test("extracts a single uppercase initial for projects on the rail", () => {
    expect(projectInitial("operad")).toBe("O");
    expect(projectInitial("Alpha")).toBe("A");
    expect(projectInitial("  comonad")).toBe("C");
    expect(projectInitial("项目")).toBe("项");
    expect(projectInitial("   ")).toBe("");
  });

  test("includes a non-zero count in the rail item label", () => {
    expect(railItemLabel("Inbox", 3)).toBe("Inbox, 3");
    expect(railItemLabel("Inbox", 0)).toBe("Inbox");
    expect(railItemLabel("Tasks")).toBe("Tasks");
  });

  test("the buttons' centre equals the toggle row's centre and the group is centred in the rail", () => {
    const appSource = readFileSync(join(DESKTOP, "app", "App.tsx"), "utf8");
    const config = JSON.parse(readFileSync(join(DESKTOP, "app", "nsh.json"), "utf8")) as {
      readonly theme: { readonly cssVars: { readonly light: Record<string, string> } };
    };

    expect(appSource).toContain("titleBar={windowTitleBar(platform.os, isSidebarClosed())}");
    expect(appSource).toContain("TITLE_BAR_HEIGHT");
    expect(config.theme.cssVars.light["size-sidebar-icon"]).toBe(`${SIDEBAR_RAIL_WIDTH}px`);

    const rowCentre = TITLE_BAR_HEIGHT / 2;
    const closed = trafficLightsOffset(true);
    const open = trafficLightsOffset(false);
    expect(closed.y + TRAFFIC_LIGHT_HEIGHT / 2).toBe(rowCentre);
    expect(open.y + TRAFFIC_LIGHT_HEIGHT / 2).toBe(rowCentre);
    expect(closed.y).toBe(open.y);
    const left = closed.x;
    const right = SIDEBAR_RAIL_WIDTH - (left + TRAFFIC_LIGHTS_WIDTH);
    expect(left).toBe(6);
    expect(right).toBe(left);
    expect(open.x).toBe(SIDEBAR_OPEN_PADDING_X + TITLE_ROW_PADDING_X);
    expect(open.x).toBe(18);

    const macClosed = windowTitleBar("macos", true);
    const macOpen = windowTitleBar("macos", false);
    expect(macClosed.style).toBe("hidden");
    expect(macClosed.height).toBe(TITLE_BAR_HEIGHT);
    expect(macClosed.controlsOffset).toEqual(closed);
    expect(macOpen.controlsOffset).toEqual(open);

    for (const os of ["windows", "linux"]) {
      const titleBar = windowTitleBar(os, true);
      expect(titleBar.style).toBe("hidden");
      expect(titleBar.height).toBe(TITLE_BAR_HEIGHT);
      expect(titleBar.controlsOffset).toBeUndefined();
    }
  });

  test("one glass surface: root carries the macOS backdrop and 68% tint matching bundle.css, sidebar carries neither", () => {
    const appSource = readFileSync(join(DESKTOP, "app", "App.tsx"), "utf8");
    const uiSource = readFileSync(join(DESKTOP, "app", "ui.tsx"), "utf8");
    const css = readFileSync(join(DESKTOP, "design", "system", "components", "bundle.css"), "utf8");

    // Root view carries the macOS sidebar backdrop; Sidebar view does not.
    const rootTag = /<View\s+testID="root"[\s\S]*?>/.exec(appSource)?.[0] ?? "";
    const sidebarTag = /<View\s+testID="sidebar"[\s\S]*?>/.exec(appSource)?.[0] ?? "";
    expect(rootTag).toContain("macos={{ backdrop: windowLook().backdrop }}");
    expect(sidebarTag).not.toContain("backdrop");
    expect(appSource).not.toContain("FRAME.glass");

    // The 68% of the glass stays in one place (GLASS_PERCENT), which makes the default look and matches bundle.css (.op-glass).
    expect(uiSource).not.toContain("ground/68");
    expect(sidebarLook(TRANSPARENCY_DEFAULT, "#E7E7EC", true).groundClass).toBe(`bg-ground/${GLASS_PERCENT}`);
    expect(css).toContain(`.op-glass{background:color-mix(in srgb,var(--ground) ${GLASS_PERCENT}%,transparent)}`);
  });
});
