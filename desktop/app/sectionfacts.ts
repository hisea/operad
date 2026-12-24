// The app's own hold of what it has learned of the server's sections of Settings (../src/logic/sectionfacts.ts), as a
// signal: a link in a message to one of them makes no read of its own.
import { signal } from "nsh";
import { SectionFacts } from "../src/logic/sectionfacts";
import type { ServerSections } from "../src/logic/settingspage";

const known = signal<ServerSections>({ tailnet: undefined, agents: undefined, nodes: undefined });
const facts = new SectionFacts((next) => known.set(next));

export const serverSections = (): ServerSections => known();
export const forgetSections = (): void => facts.forget();
export const sectionLearner = (): ReturnType<SectionFacts["learner"]> => facts.learner();
