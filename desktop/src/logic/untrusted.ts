// What a theme file is allowed to put in front of a person. A theme file is
// untrusted input: nothing from it reaches the screen except its name, with
// control and invisible characters taken out and its length capped, and a
// refusal line, which may repeat a key or a value of the file, treated the
// same way. Nothing here reads a file.

/** The largest theme file the app reads, in bytes; a larger one is refused unread. */
export const THEME_FILE_MAX_BYTES = 512 * 1024;
/** The most characters of a theme's name that are shown. */
export const NAME_MAX = 40;
/** The most characters of a refusal line that are shown. */
export const LINE_MAX = 160;

/**
 * `text` as one line of at most `max` characters: control characters and line
 * breaks become a space, invisible and direction-changing characters are
 * dropped, runs of spaces become one, and the ends are trimmed.
 */
export function cleanText(text: string, max: number): string {
  const plain = text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return [...plain].slice(0, max).join("").trim();
}

/** A theme's or a file's name as it may be shown. */
export function cleanName(text: string): string {
  return cleanText(text, NAME_MAX);
}

/** A refusal line as it may be shown. */
export function cleanLine(text: string): string {
  return cleanText(text, LINE_MAX);
}

/** Whether `name` is one entry of a folder: no path separator of either system, no NUL, not `.` or `..`, not empty. */
export function isEntryName(name: string): boolean {
  return name !== "" && name !== "." && name !== ".." && !/[/\\\0]/.test(name);
}
