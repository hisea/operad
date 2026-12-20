/**
 * The paths `bun run lint` covers, in the two parts of the check (ADR 0002 D8):
 * the server part lints what needs no nsh, the apps part lints the Native Shell
 * folders, which need nsh's generated types. Together they are every path of the
 * whole lint.
 */
export const NSH_FOLDERS: readonly string[] = [
  "desktop/app",
  "desktop/chat-check",
  "desktop/operad-path-check",
  "ios/tailnet-probe",
  "ios/app",
];
export const SERVER_LINT_PATHS: readonly string[] = [
  "src",
  "test",
  "scripts",
  "bin",
  "desktop/src",
  "desktop/test",
];
export const ALL_LINT_PATHS: readonly string[] = [...SERVER_LINT_PATHS, ...NSH_FOLDERS];

export type LintPart = "server" | "apps";

/** The paths one part lints; no part lints all of them. */
export function lintPathsOf(part: LintPart | undefined): readonly string[] {
  if (part === "server") return SERVER_LINT_PATHS;
  if (part === "apps") return NSH_FOLDERS;
  return ALL_LINT_PATHS;
}
