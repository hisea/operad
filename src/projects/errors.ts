/** Errors the projects module reports to its callers. */

export class ProjectError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** A merge began but main moved or could not be written. */
export class MergeError extends ProjectError {}
