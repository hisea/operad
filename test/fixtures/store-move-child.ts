/**
 * A process a test kills while it moves a store to schema 5: `rows` when a
 * part of the rows is moved, `version` when all are and only the new version
 * is still to be written. It stands still there, inside the transaction, and
 * keeps no changed page in memory, so what it moved so far is on disk.
 */

import { Database } from "bun:sqlite";
import { join } from "node:path";
import { openStore } from "../../src/index.ts";
import { writeMarker } from "../marker.ts";

const root = process.argv[2];
const stage = process.argv[3];
if (root === undefined || stage === undefined) throw new Error("give the test's folder and the point");

let removals = 0;

function standAt(point: string): void {
  if (point !== stage) return;
  writeMarker(join(root ?? "", "reached"), point);
  // Nothing after this point happens: the test kills the process here.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
}

const run = Reflect.get(Database.prototype, "run");
Reflect.set(Database.prototype, "run", function (this: Database, ...args: unknown[]): unknown {
  if (String(args[0]).startsWith("UPDATE schema_version")) standAt("version");
  return Reflect.apply(run, this, args);
});
const prepare = Reflect.get(Database.prototype, "prepare");
Reflect.set(Database.prototype, "prepare", function (this: Database, ...args: unknown[]): unknown {
  const statement: unknown = Reflect.apply(prepare, this, args);
  // The rows of what sessions were told go after every task: the second one stops half way through them.
  if (typeof statement !== "object" || statement === null || !String(args[0]).startsWith("DELETE FROM objects")) return statement;
  this.exec("PRAGMA cache_size = 1");
  this.exec("PRAGMA cache_spill = 1");
  const remove: unknown = Reflect.get(statement, "run");
  if (typeof remove !== "function") throw new Error("a statement does not run");
  Reflect.set(statement, "run", (...values: unknown[]): unknown => {
    removals += 1;
    if (removals === 2) standAt("rows");
    return Reflect.apply(remove, statement, values);
  });
  return statement;
});

openStore({ path: join(root, "store.sqlite") }).close();
throw new Error(`the move ended without reaching "${stage}"`);
