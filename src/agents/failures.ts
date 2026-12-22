/**
 * Which agent failures are passing ones: the connection was reset, refused,
 * closed or timed out, a name lookup failed, or the model's service answered
 * 5xx or was overloaded. Adapters use this on the errors their own agent
 * reports; the runner reads only the typed field on the run's end.
 */

const LOGIN =
  /\b(?:unauthori[sz]ed|not logged in|not signed in|not authenticated|authentication required|authentication_failed|invalid (?:api )?key|incorrect api key|no api key|login required|please (?:run )?\/?login|please sign in|sign in to)\b/i;

const USAGE =
  /\busage[ _-]?limit\b|\bquota\b|exceeded your (?:current )?(?:usage|plan|quota|allowance)|insufficient[ _-]credit|out of credits|credit balance|allowance is used up|\b429\b|too many requests|\brate[ _-]?limit(?:ed|ing)?\b/i;

const SETTINGS =
  /model .*(?:not found|not available|does not exist|unknown)|unknown model|invalid model|no such model|does not offer the model|unrecogni[sz]ed (?:config|option|setting|argument|flag)|unknown (?:config|option|setting|flag)|invalid (?:config|setting|argument)|model_missing|\b400\b|\b401\b|\b403\b|\b404\b/i;

const WALL_STALL = /\bstall(?:ed|ing)?\b|\bwall (?:time|limit)\b|\bwalltime\b|\bstallsecs\b/i;

const NETWORK =
  /\bECONNRESET\b|\bECONNREFUSED\b|\bECONNABORTED\b|\bECONNCLOSED\b|\bEPIPE\b|\bETIMEDOUT\b|\bESOCKETTIMEDOUT\b|\bENOTFOUND\b|\bEAI_AGAIN\b|\bEAI_NONAME\b|\bEHOSTUNREACH\b|\bENETUNREACH\b|\bENETDOWN\b|connection\s+(?:was\s+)?(?:reset|refused|closed|timed out)|connection reset by peer|socket\s+(?:connection\s+)?(?:was\s+)?(?:closed|reset|hung up|timed out)|socket hang up|closed unexpectedly|timed out|operation timeout|request timeout|socket timeout|timeout exceeded|name (?:lookup|resolution) failed|getaddrinfo|could not resolve host|\bDNS\b|network error|fetch failed|failed to fetch|connection error|transport error|stream\s+(?:disconnected|closed unexpectedly|ended unexpectedly)/i;

const SERVICE =
  /\b5\d\d\b|\boverloaded\b|\boverload(?:_error)?\b|service unavailable|bad gateway|gateway timeout|internal server error|server error|temporarily unavailable|temporarily overloaded/i;

/** True when an agent's failure message describes a passing failure. */
export function isPassingFailureMessage(message: string): boolean {
  const text = message.trim();
  if (text.length === 0) return false;
  if (LOGIN.test(text) || USAGE.test(text) || SETTINGS.test(text) || WALL_STALL.test(text)) {
    return false;
  }
  return NETWORK.test(text) || SERVICE.test(text);
}

/** A message that says the model's service takes no more right now. */
export const UNAVAILABLE = /\b429\b|\b(?:503|529)\b|overloaded|rate[ _-]?limit|too many requests/i;
/** A message that says the plan is used up. */
export const USAGE_LIMIT =
  /usage[ _-]?limit|quota|exceeded your (?:current )?(?:usage|plan|quota)|insufficient[ _-]credit|out of credits/i;
const RETRY_AFTER =
  /\b(?:retry[- ]after|try again (?:in|after)|retry in|available(?: again)? in|resets? in)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hrs?|hours?|d|days?|w|weeks?|mo(?:nths?)?)?(?![a-z])/i;

/** The seconds a model's message says to wait. */
export function retryAfterSecsOf(message: string): number | undefined {
  const found = RETRY_AFTER.exec(message);
  if (found === null) return undefined;
  const unit = found[2];
  if (unit === undefined && /^\s*[a-z]/i.test(message.slice(found.index + found[0].length))) {
    return undefined;
  }
  const value = Number(found[1]);
  if (!Number.isFinite(value) || value <= 0) return undefined;
  const unitName = (unit ?? "s").toLowerCase();
  const factor =
    unitName.startsWith("millisecond") || unitName === "ms"
      ? 1 / 1000
      : unitName.startsWith("min") || unitName === "m"
        ? 60
        : unitName.startsWith("h")
          ? 60 * 60
          : unitName.startsWith("mo")
            ? 30 * 24 * 60 * 60
            : unitName.startsWith("w")
              ? 7 * 24 * 60 * 60
              : unitName.startsWith("d")
                ? 24 * 60 * 60
                : 1;
  const seconds = Math.ceil(value * factor);
  return seconds > 0 ? seconds : undefined;
}
