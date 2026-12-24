// What the app has learned of the sections of Settings that depend on the server (./settingspage.ts), from the reads it
// makes anyway. Nothing is known until a read answers, and another server is asked anew.
import type { ServerSections } from "./settingspage";

const NOTHING: ServerSections = { tailnet: undefined, agents: undefined, nodes: undefined };

export class SectionFacts {
  private known: ServerSections = NOTHING;
  /** Moves with each server: an answer of a read made for the one before says nothing about this one. */
  private server = 0;

  constructor(private readonly changed: (known: ServerSections) => void) {}

  forget(): void {
    this.server += 1;
    this.set(NOTHING);
  }

  /** What a reader of the server in use now tells the app with: whether the server has a section. */
  learner(): (section: keyof ServerSections, there: boolean) => void {
    const of = this.server;
    return (section, there) => {
      if (of === this.server && this.known[section] !== there) this.set({ ...this.known, [section]: there });
    };
  }

  private set(known: ServerSections): void {
    this.known = known;
    this.changed(known);
  }
}
