// Which of the pixel characters a bot is (desktop/design/pixel/README.md, Bot pictures). It is worked out from the
// bot's id alone, so a bot keeps its character whatever the order of the list. With more bots than characters they
// are shared.

/** FNV-1a, 32 bits, over the id's UTF-16 code units. */
function hashOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at++) hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0;
  return hash;
}

/** The character of the bot `id`, from 0 up to `count` - 1; `count` is a positive whole number. */
export function characterOf(id: string, count: number): number {
  return hashOf(id) % count;
}
