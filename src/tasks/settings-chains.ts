/**
 * The chains of a project's settings as names, for showing a change and for
 * checking that it does not loosen one. Pure: it reads validated settings only.
 */

import {
  chainEqual,
  expandChain,
  GENERATED_CHECK_KIND,
  generatedDefaultChain,
  type ChainLink,
} from "./chain.ts";
import type { ProjectSettings } from "./project-settings.ts";

/** The name under which the chain of a task that names no kind is kept. */
export const NO_KIND_CHAIN = "a task that names no kind";

/** Every chain the settings give: one from each kind, and the one a task with no kind runs. */
export function chainsOf(settings: ProjectSettings): ReadonlyMap<string, readonly ChainLink[]> {
  const chains = new Map<string, readonly ChainLink[]>();
  if (settings.kinds === undefined) {
    const links = generatedDefaultChain(settings).links;
    for (const [at, link] of links.entries()) chains.set(link.kind, links.slice(at));
    chains.set(NO_KIND_CHAIN, links);
    return chains;
  }
  for (const name of Object.keys(settings.kinds)) chains.set(name, expandChain(settings, name));
  chains.set(NO_KIND_CHAIN, expandChain(settings));
  return chains;
}

/** The kinds nothing else's `then` names: where a chain starts. */
function heads(settings: ProjectSettings): readonly string[] {
  if (settings.kinds === undefined) return [generatedDefaultChain(settings).links[0]?.kind ?? "code"];
  const named = new Set(Object.values(settings.kinds).map((kind) => kind.then));
  return Object.keys(settings.kinds).filter((name) => !named.has(name));
}

function label(link: ChainLink): string {
  if (link.doer === "person") return `${link.kind} (person)`;
  if (link.kind === GENERATED_CHECK_KIND && link.doer === "exec") return `${link.kind} (checks)`;
  return link.reviews ? `${link.kind} (review)` : link.kind;
}

function chainText(chain: readonly ChainLink[] | undefined): string {
  return chain === undefined ? "none" : chain.map(label).join(" -> ");
}

/**
 * The chains a change alters, as `before` and `after` lines for each: every
 * chain start in either settings whose links differ, and the chain of a task
 * that names no kind.
 */
export function chainChangeLines(before: ProjectSettings, after: ProjectSettings): readonly string[] {
  const left = chainsOf(before);
  const right = chainsOf(after);
  const names = [...new Set([...heads(before), ...heads(after)])];
  const lines: string[] = [];
  for (const name of [...names, NO_KIND_CHAIN]) {
    const was = left.get(name);
    const now = right.get(name);
    if (was !== undefined && now !== undefined && chainEqual(was, now)) continue;
    const from = name === NO_KIND_CHAIN ? `Chain of ${name}` : `Chain from ${name}`;
    lines.push(`${from}, before: ${chainText(was)}`, `${from}, after: ${chainText(now)}`);
  }
  return lines;
}
