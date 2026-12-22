// `nsh test`: can nsh draw the raised look? The styles it can assert, on each
// platform nsh runs the app as (what `viewStyle` reports is what the app set;
// how a platform paints it is for the owner's eyes).
import { expect, open, test } from "nsh/test";

for (const platform of ["macos", "windows", "linux"] as const) {
  test(`${platform}: a pill, a highlight and a raised row keep their shadow layers`, async () => {
    const app = await open("./raised-check.tsx", { platform, width: 400, height: 300, clock: {}, colorScheme: "light" });
    const pill = app.viewStyle("id:pill");
    expect(pill?.cornerRadii).toEqual([9999, 9999, 9999, 9999]);
    // The pill's words start 12 inside it, as the board's pill.
    expect((app.layout("id:pill >> text:Done")?.x ?? 0) - (app.layout("id:pill")?.x ?? 0)).toBe(12);
    expect(pill?.boxShadow?.length).toBe(3);
    expect(pill?.boxShadow?.[0]).toMatchObject({ x: 0, y: 0, blur: 0, spread: 1, inset: false });
    expect(pill?.boxShadow?.[2]).toMatchObject({ x: 0, y: 3, blur: 8, spread: 0, inset: false });
    const pri = app.viewStyle("id:pri");
    expect(pri?.boxShadow?.length).toBe(2);
    expect(pri?.boxShadow?.[0]).toMatchObject({ x: 0, y: 1, blur: 0, inset: true });
    expect(pri?.boxShadow?.[1]).toMatchObject({ y: 1, blur: 2, inset: false });
    expect(app.viewStyle("id:row")?.cornerRadii).toEqual([12, 12, 12, 12]);
    expect(app.viewStyle("id:row")?.boxShadow?.length).toBe(3);
    expect(app.viewStyle("id:well")?.cornerRadii).toEqual([16, 16, 16, 16]);
    expect(app.viewStyle("id:well")?.boxShadow).toBeUndefined();
  });
}

for (const scheme of ["light", "dark"] as const) {
  test(`${scheme}: the theme's lift and well reach a view by class, its shadows by ./raised, and both follow the appearance`, async () => {
    const app = await open("./raised-check.tsx", { platform: "macos", width: 400, height: 400, clock: {}, colorScheme: scheme });
    const other = scheme === "light" ? "dark" : "light";
    const check = (now: "light" | "dark"): void => {
      const lifted = app.viewStyle("id:by-token");
      expect(lifted?.backgroundColor).toBe(now === "light" ? "#ffffffff" : "#212126ff");
      expect(lifted?.boxShadow?.length).toBe(now === "light" ? 2 : 1);
      expect(lifted?.boxShadow?.some((layer) => layer.inset)).toBe(false);
      expect(app.viewStyle("id:pri-by-token")?.boxShadow?.[0]?.inset).toBe(true);
      expect(app.viewStyle("id:pri-by-token")?.boxShadow?.[0]?.color).toBe(now === "light" ? "#ffffff29" : "#ffffff80");
      expect(app.viewStyle("id:by-class")?.backgroundColor).toBe(now === "light" ? "#efeff3ff" : "#111114ff");
    };
    check(scheme);
    await app.setColorScheme(other);
    await app.waitUntil(() => app.viewStyle("id:by-token")?.backgroundColor === (other === "light" ? "#ffffffff" : "#212126ff"));
    check(other);
  });
}
