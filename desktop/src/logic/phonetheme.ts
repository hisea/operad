// The phone's theme does not follow the system's appearance, but the system's
// own parts (the tab bar, the keyboard) do. The app sets the system's
// appearance to the chosen theme's: dark for the two dark themes, light for the
// others.
import type { BuiltInId } from "./theme";

/** The appearance of the system's parts for a built-in theme. */
export function schemeOfTheme(id: BuiltInId): "light" | "dark" {
  return id === "dark" || id === "paper-dark" ? "dark" : "light";
}
