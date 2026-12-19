/** Names the check gives every child of one run so its leftover guard can prove what is its own. */

/** The environment variable that carries the run's unique token. */
export const CHECK_RUN_ENV = "OPERAD_CHECK_RUN";
/** The environment variable that carries the test file a test worker is running, when known. */
export const CHECK_TEST_FILE_ENV = "OPERAD_CHECK_TEST_FILE";
/** The exit status when a run left processes it started alive. */
export const LEFTOVER_PROCESS_EXIT = 71;
