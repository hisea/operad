/** Errors the projects module reports to its callers. */

export class ProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** A settings file that cannot be read or breaks the schema. */
export class ProjectSettingsError extends ProjectError {
  readonly field: string;

  constructor(field: string, detail: string) {
    super(`${field}: ${detail}`);
    this.field = field;
  }
}

/** A git operation the project could not complete. */
export class ProjectGitError extends ProjectError {
  readonly cwd: string;
  readonly args: readonly string[];

  constructor(cwd: string, args: readonly string[], detail: string) {
    super(`git ${args.join(" ")} in ${cwd}: ${detail}`);
    this.name = "ProjectGitError";
    this.cwd = cwd;
    this.args = [...args];
  }
}

/** A check command that failed, with its log and reason. */
export class CheckFailedError extends ProjectError {
  readonly reason: string;
  readonly log: string | undefined;

  constructor(reason: string, log?: string | undefined) {
    super(log === undefined ? reason : `${reason}; log: ${log}`);
    this.name = "CheckFailedError";
    this.reason = reason;
    this.log = log;
  }
}

/** A prepare command failed. */
export class PrepareFailedError extends ProjectError {
  readonly reason: string;
  readonly log: string | undefined;

  constructor(reason: string, log?: string | undefined) {
    super(log === undefined ? reason : `${reason}; log: ${log}`);
    this.name = "PrepareFailedError";
    this.reason = reason;
    this.log = log;
  }
}

/** A merge began but main moved or could not be written. */
export class MergeError extends ProjectError {}
