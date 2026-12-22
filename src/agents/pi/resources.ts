/** The settings and resources pi runs with: operad's alone, or the owner's own beside them. */

import type {
  DefaultResourceLoader as PiResourceLoader,
  ExtensionFactory,
  SettingsManager as PiSettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { readGivenSkills } from "../worker/skills.ts";
import type { PiLibrary } from "./pi-install.ts";
import { note, type PiRun } from "./run.ts";

type LoaderOptions = ConstructorParameters<typeof PiResourceLoader>[0];
type GivenSkills = ReturnType<typeof readGivenSkills>["skills"];

export interface PiExtension {
  readonly name: string;
  readonly factory: ExtensionFactory;
  readonly hidden: boolean;
}

export interface PiResources {
  readonly settingsManager: PiSettingsManager;
  readonly resourceLoader: PiResourceLoader;
}

/** Nothing is discovered: the only skills are the directories this step gave. */
function isolatedOptions(run: PiRun, skills: GivenSkills): Omit<LoaderOptions, "settingsManager" | "extensionFactories"> {
  return {
    cwd: run.input.cwd,
    agentDir: run.input.agentDir,
    noExtensions: true,
    noSkills: true,
    ...(skills.length === 0 ? {} : { additionalSkillPaths: skills.map((skill) => skill.path) }),
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
  };
}

/** The owner's own resources; a skill the bot lists wins a name clash with the owner's. */
function ownOptions(
  pi: PiLibrary,
  cwd: string,
  agentDir: string,
  skills: GivenSkills,
): Omit<LoaderOptions, "settingsManager" | "extensionFactories"> {
  if (skills.length === 0) return { cwd, agentDir };
  const given = pi.loadSkills({
    cwd,
    agentDir,
    skillPaths: skills.map((skill) => skill.path),
    includeDefaults: false,
  });
  const names = new Set(given.skills.map((skill) => skill.name));
  return {
    cwd,
    agentDir,
    skillsOverride: (base) => ({
      skills: [...given.skills, ...base.skills.filter((skill) => !names.has(skill.name))],
      diagnostics: [...given.diagnostics, ...base.diagnostics],
    }),
  };
}

/**
 * Loads pi's settings and resources. With the switch off the child is exactly
 * the one it always was. With it on, pi's own settings and resources load from
 * the owner's pi directory; the project is not trusted here, so only the
 * owner's user layer and the context files pi finds from the working directory
 * load.
 */
export async function loadResources(
  pi: PiLibrary,
  run: PiRun,
  skills: GivenSkills,
  extensions: readonly PiExtension[],
): Promise<PiResources> {
  const { input, hooks } = run;
  const ownerAgentDir = input.useOwnSettings === true ? pi.getAgentDir() : undefined;
  // A chat's compaction and retry are operad's, not the owner's settings'. A
  // chat turns retry on; a task keeps it off, and the owner's other retry
  // values (attempts and delays) still apply when the switch is on.
  const overrides = { compaction: { enabled: false }, retry: { enabled: input.retry === true } };
  const settingsManager =
    ownerAgentDir === undefined
      ? pi.SettingsManager.inMemory(overrides)
      : pi.SettingsManager.create(input.cwd, ownerAgentDir, { projectTrusted: false });
  const options: LoaderOptions = {
    ...(ownerAgentDir === undefined
      ? isolatedOptions(run, skills)
      : ownOptions(pi, input.cwd, ownerAgentDir, skills)),
    settingsManager,
    extensionFactories: [...extensions],
  };
  const resourceLoader = new pi.DefaultResourceLoader(options);
  await resourceLoader.reload();
  // Again after the load: the owner's files are read in it.
  settingsManager.applyOverrides(overrides);
  hooks.observeResources?.({
    settings: {
      compaction: settingsManager.getCompactionEnabled(),
      retry: settingsManager.getRetryEnabled(),
    },
    loader: {
      cwd: options.cwd,
      agentDir: options.agentDir,
      noExtensions: options.noExtensions,
      noSkills: options.noSkills,
      noPromptTemplates: options.noPromptTemplates,
      noThemes: options.noThemes,
      noContextFiles: options.noContextFiles,
      additionalSkillPaths: options.additionalSkillPaths,
      hasSkillsOverride: options.skillsOverride !== undefined,
      extensions: extensions.map((entry) => entry.name),
    },
  });
  if ((input.skills ?? []).length > 0) {
    const names = resourceLoader.getSkills().skills.map((skill) => skill.name);
    note(run.io, `skills: ${names.length === 0 ? "none" : names.join(", ")}`);
  }
  return { settingsManager, resourceLoader };
}
