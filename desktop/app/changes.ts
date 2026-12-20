// The app's one follower of the change stream, and the clock its reads wait on
// (`setTimeout`, which `nsh test` runs on a manual clock).
import { ChangeHub, type ReadClock } from "../src/logic/changes";

export const changes = new ChangeHub();

export const readClock: ReadClock = {
  setTimeout: (tick, ms) => setTimeout(tick, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};
