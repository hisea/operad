/**
 * Where a request of the window goes: `path` on the server's origin, and only
 * under `/v1/`. A path that could name another host or leave `/v1/` (`//`,
 * `@` or a backslash before the query) is refused, so the token never goes
 * anywhere else.
 */
export function serverAddress(base: string, path: string): string | undefined {
  const beforeQuery = path.split("?")[0] ?? "";
  if (!beforeQuery.startsWith("/v1/") || beforeQuery.includes("//") || beforeQuery.includes("@") || beforeQuery.includes("\\")) {
    return undefined;
  }
  let url: URL;
  let origin: string;
  try {
    url = new URL(path, base);
    origin = new URL(base).origin;
  } catch {
    return undefined;
  }
  if (url.origin !== origin || !url.pathname.startsWith("/v1/")) return undefined;
  return url.href;
}
