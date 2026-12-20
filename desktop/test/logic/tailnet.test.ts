import { describe, expect, test } from "bun:test";
import {
  createTailnetFetch,
  DEFAULT_CONTROL_URL,
  isStreamRequest,
  isTailnetUrl,
  isTailscaleHost,
  LOGIN_GRACE_MS,
  mapBackendStatus,
  NETWORK_RECOVERY_WAIT_MS,
  NETWORK_RECOVERY_WINDOW_MS,
  PollingTailnetBackend,
  STATUS_POLL_RUNNING_MS,
  STATUS_POLL_STARTING_MS,
  TAILNET_SECRET_HEADER,
  TAILNET_TARGET_HEADER,
  tailnetHostname,
  tailnetStateText,
  TailnetNodeError,
  TailnetNodeManager,
  type NativeTailnetModule,
  type NativeTailnetStatus,
  type NetworkPathSnapshot,
  type NetworkPathSource,
  type TailnetNodeBackend,
  type TailnetNodeConfiguration,
  type TailnetNodeState,
  type TailnetProxyInfo,
} from "../../src/logic/tailnet";
import { setWordsLanguage, TAILNET_WORDS } from "../../src/logic/words";

/** Event-driven door: `pass()` suspends while held, and `open()` releases all waiters. */
class Gate {
  private held = false;
  private waiters: Array<() => void> = [];

  hold(): void {
    this.held = true;
  }

  open(): void {
    this.held = false;
    const list = this.waiters;
    this.waiters = [];
    for (const resolve of list) resolve();
  }

  async pass(): Promise<void> {
    if (!this.held) return;
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
  }
}

/** Deterministic test clock: `pause` ends only when `advance` crosses its deadline or `signal` aborts. */
class TestClock {
  private currentMs: number;
  private sleepers = new Set<{ readonly deadline: number; readonly resolve: () => void }>();
  private watchers = new Set<{ readonly check: (deadlines: number[]) => boolean; readonly resolve: (d: number[]) => void }>();

  constructor(startMs = 1_000_000) {
    this.currentMs = startMs;
  }

  now = (): number => this.currentMs;

  pause = (ms: number, signal?: AbortSignal): Promise<void> => {
    const deadline = this.currentMs + ms;
    if (signal?.aborted === true || deadline <= this.currentMs) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const sleeper = {
        deadline,
        resolve: () => {
          signal?.removeEventListener("abort", onAbort);
          this.sleepers.delete(sleeper);
          resolve();
        },
      };
      const onAbort = (): void => {
        this.sleepers.delete(sleeper);
        resolve();
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.sleepers.add(sleeper);
      this.notifyWatchers();
    });
  };

  advance(ms: number): void {
    this.currentMs += ms;
    const due = [...this.sleepers].filter((s) => s.deadline <= this.currentMs);
    for (const sleeper of due) sleeper.resolve();
    this.notifyWatchers();
  }

  deadlines(): number[] {
    return [...this.sleepers].map((s) => s.deadline);
  }

  waitForPauses(check: (deadlines: number[]) => boolean): Promise<number[]> {
    const current = this.deadlines();
    if (check(current)) return Promise.resolve(current);
    return new Promise<number[]>((resolve) => {
      this.watchers.add({ check, resolve });
    });
  }

  waitForAnyPause(): Promise<number[]> {
    return this.waitForPauses((d) => d.length > 0);
  }

  waitForPauseEndingAt(deadline: number): Promise<number[]> {
    return this.waitForPauses((d) => d.some((item) => Math.abs(item - deadline) < 1));
  }

  private notifyWatchers(): void {
    const deadlines = this.deadlines();
    for (const watcher of [...this.watchers]) {
      if (watcher.check(deadlines)) {
        this.watchers.delete(watcher);
        watcher.resolve(deadlines);
      }
    }
  }
}

/** Fake network path monitor controlled by the test. */
class FakeNetwork implements NetworkPathSource {
  private _current: NetworkPathSnapshot;
  private observers = new Set<(snapshot: NetworkPathSnapshot) => void>();

  constructor(initial: NetworkPathSnapshot) {
    this._current = initial;
  }

  get current(): NetworkPathSnapshot {
    return this._current;
  }

  addObserver(observer: (snapshot: NetworkPathSnapshot) => void): () => void {
    this.observers.add(observer);
    return () => {
      this.observers.delete(observer);
    };
  }

  set(snapshot: NetworkPathSnapshot): void {
    this._current = snapshot;
    for (const observer of [...this.observers]) observer(snapshot);
  }
}

/** Fake backend recording manager calls without touching Tailscale. */
class FakeTailnetBackend implements TailnetNodeBackend {
  onStateChange?: (state: TailnetNodeState) => void;
  onStartFailure?: (message: string) => void;

  started: TailnetNodeConfiguration[] = [];
  stopCount = 0;
  logOutCount = 0;
  sessionDrops = 0;

  nextState: TailnetNodeState = { state: "running", tailnet: "example.ts.net" };
  publishesOnStart = true;
  startError: Error | undefined;
  currentProxy: TailnetProxyInfo = { proxyUrl: "http://127.0.0.1:41001", secret: "secret-1" };
  nextProxyAfterDrop: TailnetProxyInfo | undefined;

  readonly startGate = new Gate();
  readonly stopGate = new Gate();

  private readonly watchers = new Set<() => void>();

  private notify(): void {
    for (const w of [...this.watchers]) w();
  }

  until(check: () => boolean): Promise<void> {
    if (check()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const handler = (): void => {
        if (check()) {
          this.watchers.delete(handler);
          resolve();
        }
      };
      this.watchers.add(handler);
    });
  }

  async start(configuration: TailnetNodeConfiguration): Promise<void> {
    this.started.push(configuration);
    this.notify();
    await this.startGate.pass();
    if (this.startError !== undefined) throw this.startError;
    if (this.publishesOnStart) this.onStateChange?.(this.nextState);
  }

  async stop(): Promise<void> {
    this.stopCount += 1;
    this.notify();
    await this.stopGate.pass();
    this.onStateChange?.({ state: "stopped" });
  }

  async logOut(): Promise<void> {
    this.logOutCount += 1;
    this.notify();
    this.onStateChange?.({ state: "stopped" });
  }

  async proxy(): Promise<TailnetProxyInfo> {
    return this.currentProxy;
  }

  dropSession(): void {
    this.sessionDrops += 1;
    if (this.nextProxyAfterDrop !== undefined) {
      this.currentProxy = this.nextProxyAfterDrop;
      this.nextProxyAfterDrop = undefined;
    }
    this.notify();
  }

  publish(state: TailnetNodeState): void {
    this.onStateChange?.(state);
  }
}

function untilManager(manager: TailnetNodeManager, check: () => boolean): Promise<void> {
  if (check()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const unsubscribe = manager.subscribe(() => {
      if (check()) {
        unsubscribe();
        resolve();
      }
    });
  });
}

function makeHarness(
  options: {
    readonly backend?: FakeTailnetBackend;
    readonly initialEnabled?: boolean;
    readonly hostname?: string;
    readonly network?: NetworkPathSource;
    readonly startWaitMs?: number;
  } = {},
) {
  let storedEnabled = options.initialEnabled ?? false;
  const clock = new TestClock();
  const opened: string[] = [];
  let dismissed = 0;
  const backend = options.backend ?? new FakeTailnetBackend();
  const manager = new TailnetNodeManager({
    hostname: options.hostname ?? "operad-test",
    backend,
    readEnabled: () => storedEnabled,
    writeEnabled: (value) => {
      storedEnabled = value;
    },
    now: clock.now,
    pause: clock.pause,
    presentLogin: (url) => opened.push(url),
    dismissLogin: () => {
      dismissed += 1;
    },
    ...(options.network === undefined ? {} : { network: options.network }),
    ...(options.startWaitMs === undefined ? {} : { startWaitMs: options.startWaitMs }),
  });
  return {
    manager,
    backend,
    clock,
    opened,
    get dismissed() {
      return dismissed;
    },
    get storedEnabled() {
      return storedEnabled;
    },
  };
}

describe("tailnet hostname and address classification", () => {
  test("hostname is a sanitized DNS label", () => {
    expect(tailnetHostname("Hai's iPhone")).toBe("operad-hai-s-iphone");
    expect(tailnetHostname("  MacBook Pro  ")).toBe("operad-macbook-pro");
    expect(tailnetHostname("李的 iPhone")).toBe("operad-iphone");
    expect(tailnetHostname("---")).toBe("operad-iphone");
    expect(tailnetHostname("")).toBe("operad-iphone");
    const long = tailnetHostname("a".repeat(80));
    expect(long.length).toBeLessThanOrEqual(63);
    expect(long.endsWith("-")).toBe(false);
    const trailingDash = tailnetHostname(`${"a".repeat(55)}-b`);
    expect(trailingDash.length).toBeLessThanOrEqual(63);
    expect(trailingDash.endsWith("-")).toBe(false);
  });

  test("identifies MagicDNS, CGNAT IPv4, and Tailscale IPv6 addresses", () => {
    expect(isTailnetUrl("https://mac.example.ts.net/v1/inbox")).toBe(true);
    expect(isTailnetUrl("https://MAC.EXAMPLE.TS.NET./v1/inbox")).toBe(true);
    expect(isTailnetUrl("https://100.64.0.1:7480")).toBe(true);
    expect(isTailnetUrl("https://100.127.255.254:7480")).toBe(true);
    expect(isTailnetUrl("https://[fd7a:115c:a1e0::1]:7480")).toBe(true);
    expect(isTailscaleHost("fd7a:115c:a1e0:ab12::3")).toBe(true);

    expect(isTailnetUrl("http://192.168.1.20:8766")).toBe(false);
    expect(isTailnetUrl("http://127.0.0.1:8766")).toBe(false);
    expect(isTailnetUrl("https://100.63.255.255:7480")).toBe(false);
    expect(isTailnetUrl("https://100.128.0.1:7480")).toBe(false);
    expect(isTailnetUrl("https://ts.net")).toBe(false);
    expect(isTailnetUrl("https://example.com")).toBe(false);
    expect(isTailnetUrl("https://[fd7a:115c:a1e1::1]:7480")).toBe(false);
    expect(isTailnetUrl("not-a-url")).toBe(false);
  });

  test("identifies SSE stream requests by Accept header or /events path", () => {
    expect(isStreamRequest("https://mac.example.ts.net/v1/chats/c1/events", { headers: { accept: "text/event-stream" } })).toBe(true);
    expect(isStreamRequest("https://mac.example.ts.net/v1/other", { headers: { Accept: "text/event-stream" } })).toBe(true);
    expect(isStreamRequest("https://mac.example.ts.net/v1/chats/c1/events")).toBe(true);
    expect(isStreamRequest("https://mac.example.ts.net/v1/chats")).toBe(false);
  });

  test("maps libtailscale BackendState to the three UI states", () => {
    expect(mapBackendStatus({ backendState: "Running", tailnet: "example.ts.net" })).toEqual({
      state: "running",
      tailnet: "example.ts.net",
    });
    expect(mapBackendStatus({ backendState: "Running" })).toEqual({ state: "running" });
    expect(mapBackendStatus({ backendState: "NeedsLogin", authUrl: "https://login.tailscale.com/a/123" })).toEqual({
      state: "needsLogin",
      loginUrl: "https://login.tailscale.com/a/123",
    });
    expect(mapBackendStatus({ backendState: "NeedsMachineAuth", authUrl: "" })).toEqual({ state: "needsLogin" });
    expect(mapBackendStatus({ backendState: "Stopped" })).toEqual({ state: "stopped" });
    expect(mapBackendStatus({ backendState: "Starting" })).toBeUndefined();
    expect(mapBackendStatus({ backendState: "NoState" })).toBeUndefined();
  });
});

describe("TailnetNodeManager", () => {
  test("node is off by default", () => {
    const { manager, backend } = makeHarness();
    expect(manager.isEnabled).toBe(false);
    expect(manager.state).toEqual({ state: "stopped" });
    expect(manager.stateText).toBe(TAILNET_WORDS.stopped);
    expect(manager.hostname).toBe("operad-test");
    expect(backend.started).toEqual([]);
  });

  test("turning on starts the node and shows the tailnet", async () => {
    const { manager, backend } = makeHarness();
    backend.nextState = { state: "running", tailnet: "example.ts.net" };

    await manager.setEnabled(true);

    expect(manager.isEnabled).toBe(true);
    expect(backend.started).toEqual([{ hostname: "operad-test", controlUrl: DEFAULT_CONTROL_URL }]);
    expect(manager.state).toEqual({ state: "running", tailnet: "example.ts.net" });
    expect(manager.tailnetName).toBe("example.ts.net");
    expect(manager.stateText).toBe(TAILNET_WORDS.running);
  });

  test("needsLogin shows the URL, opens it once, reopens on tap, and dismisses on running", async () => {
    const login = "https://login.tailscale.com/a/abcdef";
    const h = makeHarness();
    h.backend.nextState = { state: "needsLogin", loginUrl: login };

    await h.manager.setEnabled(true);

    expect(h.manager.state).toEqual({ state: "needsLogin", loginUrl: login });
    expect(h.manager.loginUrl).toBe(login);
    expect(h.opened).toEqual([login]);
    expect(h.manager.stateText).toBe(TAILNET_WORDS.needsLogin);

    h.backend.publish({ state: "needsLogin", loginUrl: login });
    expect(h.opened).toEqual([login]);

    h.manager.openLoginPage();
    expect(h.opened).toEqual([login, login]);

    h.backend.publish({ state: "running", tailnet: "example.ts.net" });
    expect(h.dismissed).toBe(1);
    expect(h.manager.state).toEqual({ state: "running", tailnet: "example.ts.net" });
  });

  test("turning off stops the node without logging out", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);
    await h.manager.setEnabled(false);

    expect(h.manager.isEnabled).toBe(false);
    expect(h.backend.stopCount).toBe(1);
    expect(h.backend.logOutCount).toBe(0);
    expect(h.manager.state).toEqual({ state: "stopped" });
    expect(h.storedEnabled).toBe(false);
  });

  test("logOut forgets the node and clears the enabled switch", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    await h.manager.logOut();

    expect(h.backend.logOutCount).toBe(1);
    expect(h.manager.state).toEqual({ state: "stopped" });
    expect(h.manager.isEnabled).toBe(false);
    expect(h.storedEnabled).toBe(false);
  });

  test("background stops the node unless a stream was open", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);
    expect(h.backend.started.length).toBe(1);

    await h.manager.enteredBackground(false);
    expect(h.backend.stopCount).toBe(1);
    expect(h.manager.state).toEqual({ state: "stopped" });
    expect(h.manager.isEnabled).toBe(true);

    await h.manager.enteredForeground();
    expect(h.backend.started.length).toBe(2);
    expect(h.manager.isRunning).toBe(true);

    await h.manager.enteredBackground(true);
    expect(h.backend.stopCount).toBe(1);
    expect(h.manager.isRunning).toBe(true);

    await h.manager.enteredForeground();
    expect(h.backend.started.length).toBe(2);
    expect(h.manager.isRunning).toBe(true);
  });

  test("foreground starts an enabled node and leaves a disabled one alone", async () => {
    const h = makeHarness();
    await h.manager.enteredForeground();
    expect(h.backend.started.length).toBe(0);

    await h.manager.setEnabled(true);
    await h.manager.enteredBackground(false);
    expect(h.backend.stopCount).toBe(1);

    await h.manager.enteredForeground();
    expect(h.backend.started.length).toBe(2);
    expect(h.manager.isRunning).toBe(true);
  });

  test("enabled choice survives relaunch without auto-starting on construction", () => {
    const h = makeHarness({ initialEnabled: true });
    expect(h.manager.isEnabled).toBe(true);
    expect(h.manager.state).toEqual({ state: "stopped" });
    expect(h.backend.started.length).toBe(0);
  });

  test("start-to-running duration is measured when running arrives", async () => {
    const h = makeHarness();
    h.backend.publishesOnStart = false;

    await h.manager.setEnabled(true);
    expect(h.manager.lastStartMs).toBeUndefined();
    h.clock.advance(1_500);
    h.backend.publish({ state: "running" });

    expect(h.manager.lastStartMs).toBe(1_500);
  });

  test("stopForUnpair stops the node and keeps the stored enabled choice", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);
    await h.manager.stopForUnpair();

    expect(h.backend.stopCount).toBe(1);
    expect(h.manager.state).toEqual({ state: "stopped" });
    expect(h.manager.isEnabled).toBe(true);
    expect(h.storedEnabled).toBe(true);
  });

  test("background during a fresh login keeps the node waiting and does not reopen login", async () => {
    const login = "https://login.tailscale.com/a/abcdef";
    const h = makeHarness();
    h.backend.nextState = { state: "needsLogin", loginUrl: login };

    await h.manager.setEnabled(true);
    h.clock.advance(60_000);
    await h.manager.enteredBackground(false);

    expect(h.backend.stopCount).toBe(0);
    expect(h.manager.state).toEqual({ state: "needsLogin", loginUrl: login });

    await h.manager.enteredForeground();
    expect(h.opened).toEqual([login]);
    expect(h.backend.started.length).toBe(1);
  });

  test("background after login grace expires stops the node", async () => {
    const login = "https://login.tailscale.com/a/abcdef";
    const h = makeHarness();
    h.backend.nextState = { state: "needsLogin", loginUrl: login };

    await h.manager.setEnabled(true);
    h.clock.advance(LOGIN_GRACE_MS + 1_000);
    await h.manager.enteredBackground(false);

    expect(h.backend.stopCount).toBe(1);
    expect(h.manager.state).toEqual({ state: "stopped" });
  });

  test("foreground waits for an in-flight background stop before starting", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.backend.stopGate.hold();
    const bg = h.manager.enteredBackground(false);
    await h.backend.until(() => h.backend.stopCount === 1);
    const fg = h.manager.enteredForeground();
    await untilManager(h.manager, () => h.manager.foregroundStartPending);
    expect(h.backend.started.length).toBe(1);

    h.backend.stopGate.open();
    await fg;
    await bg;

    expect(h.backend.stopCount).toBe(1);
    expect(h.backend.started.length).toBe(2);
    expect(h.manager.isRunning).toBe(true);
  });

  test("turning off closes a waiting login sheet", async () => {
    const login = "https://login.tailscale.com/a/abcdef";
    const h = makeHarness();
    h.backend.nextState = { state: "needsLogin", loginUrl: login };

    await h.manager.setEnabled(true);
    expect(h.dismissed).toBe(0);
    await h.manager.setEnabled(false);

    expect(h.dismissed).toBe(1);
    expect(h.manager.state).toEqual({ state: "stopped" });
  });

  test("foreground does not start after a second background during stop wait", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.backend.stopGate.hold();
    const bg1 = h.manager.enteredBackground(false);
    await h.backend.until(() => h.backend.stopCount === 1);
    const fg = h.manager.enteredForeground();
    await untilManager(h.manager, () => h.manager.foregroundStartPending);
    await h.manager.enteredBackground(true);
    h.backend.stopGate.open();
    await fg;
    await bg1;

    expect(h.backend.started.length).toBe(1);
    expect(h.manager.state).toEqual({ state: "stopped" });
  });

  test("foreground after stream kept node up drops stale session and arms recovery", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);
    await h.manager.enteredBackground(true);
    expect(h.manager.isRunning).toBe(true);

    await h.manager.enteredForeground();

    expect(h.backend.sessionDrops).toBe(1);
    expect(h.backend.started.length).toBe(1);
    const recovered = await h.manager.recoverAfterNetworkChange();
    expect(recovered).toBe(true);
    expect(h.backend.started.length).toBe(2);
  });

  test("foreground wait pauses its active budget in the background", async () => {
    const h = makeHarness({ startWaitMs: 500 });
    h.backend.publishesOnStart = false;
    await h.manager.setEnabled(true);
    const start = h.clock.now();

    const wait = h.manager.waitForRunning();
    await h.clock.waitForPauseEndingAt(start + 500);
    h.clock.advance(300);
    await h.manager.enteredBackground(false);
    expect(h.manager.state).toEqual({ state: "stopped" });
    h.clock.advance(60_000);
    await h.manager.enteredForeground();

    const returned = h.clock.now();
    const deadlines = await h.clock.waitForPauses((d) => d.some((item) => item > returned));
    expect(deadlines.length).toBe(1);
    expect((deadlines[0] ?? 0) - returned).toBe(200);

    await h.manager.setEnabled(false);
    expect(await wait).toBe(false);
  });

  test("foreground wait counts active time spent before and after background", async () => {
    const h = makeHarness({ startWaitMs: 200 });
    h.backend.publishesOnStart = false;
    await h.manager.setEnabled(true);

    const wait = h.manager.waitForRunning();
    await h.clock.waitForAnyPause();
    h.clock.advance(100);
    await h.manager.enteredBackground(false);
    h.clock.advance(5_000);
    await h.manager.enteredForeground();
    await h.clock.waitForAnyPause();
    h.clock.advance(150);

    expect(await wait).toBe(false);
    await h.manager.setEnabled(false);
  });

  test("foreground wait resolves true when node reaches running", async () => {
    const h = makeHarness();
    h.backend.publishesOnStart = false;
    await h.manager.setEnabled(true);

    const wait = h.manager.waitForRunning();
    await h.clock.waitForAnyPause();
    h.backend.publish({ state: "running" });

    expect(await wait).toBe(true);
  });

  test("wait with allowsBackground false ends immediately on background", async () => {
    const h = makeHarness();
    h.backend.publishesOnStart = false;
    await h.manager.setEnabled(true);

    const wait = h.manager.waitForRunning({ allowsBackground: false });
    await h.clock.waitForAnyPause();
    await h.manager.enteredBackground(true);

    expect(await wait).toBe(false);
  });

  test("turning on while stop is in flight starts after the stop completes", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.backend.stopGate.hold();
    const off = h.manager.setEnabled(false);
    await h.backend.until(() => h.backend.stopCount === 1);
    const on = h.manager.setEnabled(true);
    await untilManager(h.manager, () => h.manager.isEnabled);
    h.backend.stopGate.open();
    await on;
    await off;

    expect(h.backend.started.length).toBe(2);
    expect(h.manager.isRunning).toBe(true);
  });

  test("failed start records its message and keeps state stopped", async () => {
    const h = makeHarness();
    h.backend.startError = TailnetNodeError.notRunning();

    await h.manager.setEnabled(true);

    expect(h.manager.state).toEqual({ state: "stopped" });
    expect(h.manager.message).toBe(TAILNET_WORDS.notRunning);
  });

  test("later start failure stops the node, records message, and ends wait", async () => {
    const h = makeHarness();
    h.backend.publishesOnStart = false;
    await h.manager.setEnabled(true);

    const wait = h.manager.waitForRunning();
    await h.clock.waitForAnyPause();
    h.backend.onStartFailure?.("control plane unreachable");
    h.backend.publish({ state: "stopped" });

    expect(await wait).toBe(false);
    expect(h.manager.message).toBe("control plane unreachable");
    expect(h.manager.state).toEqual({ state: "stopped" });
  });

  test("network path change drops session, notifies observers, and does not restart yet", async () => {
    const h = makeHarness();
    const fresh: TailnetProxyInfo = { proxyUrl: "http://127.0.0.1:41002", secret: "secret-2" };
    h.backend.nextProxyAfterDrop = fresh;
    await h.manager.setEnabled(true);
    let dropCount = 0;
    h.manager.addSessionDropObserver(() => {
      dropCount += 1;
    });

    h.manager.networkPathChanged();

    expect(h.backend.sessionDrops).toBe(1);
    expect(dropCount).toBe(1);
    expect(h.backend.started.length).toBe(1);
    expect(h.backend.stopCount).toBe(0);
    expect(h.manager.isRunning).toBe(true);
    const { proxy } = await h.manager.nodeProxyWithEpoch();
    expect(proxy).toEqual(fresh);
  });

  test("observed network monitor change drops session, ignoring initial unknown->known", async () => {
    const network = new FakeNetwork({ isOnWifi: false, epoch: 0, isKnown: false });
    const h = makeHarness({ network });

    h.backend.startGate.hold();
    const start = h.manager.setEnabled(true);
    await h.backend.until(() => h.backend.started.length === 1);
    network.set({ isOnWifi: false, epoch: 1, isKnown: true });
    h.backend.startGate.open();
    await start;

    expect(h.backend.sessionDrops).toBe(0);
    expect(await h.manager.recoverAfterNetworkChange()).toBe(false);

    network.set({ isOnWifi: true, epoch: 2, isKnown: true });
    expect(h.backend.sessionDrops).toBe(1);
    expect(h.backend.started.length).toBe(1);
  });

  test("path change in background or while login is pending does nothing", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);
    await h.manager.enteredBackground(true);
    h.manager.networkPathChanged();
    expect(h.backend.sessionDrops).toBe(0);

    const login = "https://login.tailscale.com/a/abcdef";
    const h2 = makeHarness();
    h2.backend.nextState = { state: "needsLogin", loginUrl: login };
    await h2.manager.setEnabled(true);
    h2.manager.networkPathChanged();
    expect(h2.backend.sessionDrops).toBe(0);
    expect(h2.opened).toEqual([login]);
  });

  test("repeated path changes start only one recovery node and keep state", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.manager.networkPathChanged();
    h.manager.networkPathChanged();
    expect(h.backend.sessionDrops).toBe(2);
    expect(h.backend.started.length).toBe(1);

    h.backend.stopGate.hold();
    const recovery = h.manager.recoverAfterNetworkChange();
    await h.backend.until(() => h.backend.stopCount === 1);
    h.manager.networkPathChanged();
    h.manager.networkPathChanged();
    h.backend.stopGate.open();

    expect(await recovery).toBe(true);
    expect(h.backend.stopCount).toBe(1);
    expect(h.backend.started.length).toBe(2);
    expect(h.backend.logOutCount).toBe(0);
    expect(await h.manager.recoverAfterNetworkChange()).toBe(false);
    expect(h.backend.started.length).toBe(2);
  });

  test("network recovery suppresses login sheet even after start returns", async () => {
    const login = "https://login.tailscale.com/a/abcdef";
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.backend.publishesOnStart = false;
    h.manager.networkPathChanged();
    const recovery = h.manager.recoverAfterNetworkChange();
    await h.clock.waitForPauseEndingAt(h.clock.now() + NETWORK_RECOVERY_WAIT_MS);
    h.backend.publish({ state: "needsLogin", loginUrl: login });

    expect(await recovery).toBe(false);
    expect(h.opened).toEqual([]);
    expect(h.manager.state).toEqual({ state: "needsLogin", loginUrl: login });
  });

  test("timed-out or failed recovery stays armed for a later attempt", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.backend.publishesOnStart = false;
    h.manager.networkPathChanged();
    const recovery = h.manager.recoverAfterNetworkChange();
    await h.clock.waitForAnyPause();
    h.clock.advance(NETWORK_RECOVERY_WAIT_MS);
    expect(await recovery).toBe(false);
    expect(h.backend.started.length).toBe(2);

    h.backend.publish({ state: "running" });
    h.backend.publishesOnStart = true;
    expect(await h.manager.recoverAfterNetworkChange()).toBe(true);
    expect(h.backend.started.length).toBe(3);

    // Failed start during recovery also stays armed.
    h.manager.networkPathChanged();
    h.backend.startError = TailnetNodeError.notRunning();
    expect(await h.manager.recoverAfterNetworkChange()).toBe(false);
    h.backend.startError = undefined;
    await h.manager.enteredForeground();
    expect(await h.manager.recoverAfterNetworkChange()).toBe(true);
  });

  test("path change while restarted node comes up drops session and rearms", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.manager.networkPathChanged();
    h.backend.publishesOnStart = false;
    const recovery = h.manager.recoverAfterNetworkChange();
    await h.clock.waitForAnyPause();

    h.manager.networkPathChanged();
    expect(h.backend.sessionDrops).toBe(2);
    h.backend.publish({ state: "running", tailnet: "example.ts.net" });
    expect(await recovery).toBe(true);

    h.backend.publishesOnStart = true;
    expect(await h.manager.recoverAfterNetworkChange()).toBe(true);
    expect(h.backend.started.length).toBe(3);
  });

  test("old session success does not clear pending recovery; current session success does", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);
    const oldEpoch = (await h.manager.nodeProxyWithEpoch()).epoch;

    h.manager.networkPathChanged();
    h.manager.nodeRequestSucceeded(oldEpoch);
    expect(await h.manager.recoverAfterNetworkChange()).toBe(true);
    expect(h.backend.started.length).toBe(2);

    h.manager.networkPathChanged();
    const currentEpoch = (await h.manager.nodeProxyWithEpoch()).epoch;
    h.manager.nodeRequestSucceeded(currentEpoch);
    expect(await h.manager.recoverAfterNetworkChange()).toBe(false);
    expect(h.backend.started.length).toBe(2);
  });

  test("failure on old session retries without restarting node", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);
    const oldEpoch = (await h.manager.nodeProxyWithEpoch()).epoch;

    h.manager.networkPathChanged();
    expect(await h.manager.recoverAfterNetworkChange(oldEpoch)).toBe(true);
    expect(h.backend.started.length).toBe(1);
    expect(h.backend.stopCount).toBe(0);
  });

  test("pending recovery expires after the recovery window", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.manager.networkPathChanged();
    h.clock.advance(NETWORK_RECOVERY_WINDOW_MS + 1_000);
    expect(await h.manager.recoverAfterNetworkChange()).toBe(false);
    expect(h.backend.started.length).toBe(1);
  });

  test("background then foreground during recovery start leaves enabled node running", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.manager.networkPathChanged();
    h.backend.startGate.hold();
    const recovery = h.manager.recoverAfterNetworkChange();
    await h.backend.until(() => h.backend.started.length === 2);

    await h.manager.enteredBackground(false);
    const fg = h.manager.enteredForeground();
    await untilManager(h.manager, () => h.manager.foregroundStartPending);
    h.backend.startGate.open();
    await fg;
    const recovered = await recovery;

    expect(h.manager.isEnabled).toBe(true);
    expect(h.manager.isRunning).toBe(true);
    expect(recovered).toBe(true);
  });

  test("path change during background stop starts no node", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    h.backend.stopGate.hold();
    const bg = h.manager.enteredBackground(false);
    await h.backend.until(() => h.backend.stopCount === 1);
    h.manager.networkPathChanged();
    h.backend.stopGate.open();
    await bg;

    expect(h.backend.sessionDrops).toBe(0);
    expect(h.backend.started.length).toBe(1);
    expect(h.manager.state).toEqual({ state: "stopped" });
  });
});

describe("createTailnetFetch", () => {
  test("routes tailnet URLs through loopback proxy with secret and target, passes LAN directly", async () => {
    expect(TAILNET_SECRET_HEADER).toBe("x-nsh-tailnet-secret");
    expect(TAILNET_TARGET_HEADER).toBe("x-nsh-tailnet-target");
    const h = makeHarness();
    await h.manager.setEnabled(true);

    const seen: Array<{ readonly url: string; readonly headers: Headers }> = [];
    const routedFetch = createTailnetFetch({
      node: h.manager,
      systemFetch: async (url, init) => {
        seen.push({ url, headers: new Headers(init.headers) });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      },
    });

    await routedFetch("https://mac.example.ts.net/v1/inbox?limit=10", {
      method: "GET",
      headers: { authorization: "Bearer tok" },
    });
    expect(seen.length).toBe(1);
    expect(seen[0]?.url).toBe("http://127.0.0.1:41001/v1/inbox?limit=10");
    expect(seen[0]?.headers.get(TAILNET_SECRET_HEADER)).toBe("secret-1");
    expect(seen[0]?.headers.get(TAILNET_TARGET_HEADER)).toBe("https://mac.example.ts.net");
    expect(seen[0]?.headers.get("authorization")).toBe("Bearer tok");

    await routedFetch("http://192.168.1.20:8766/v1/inbox", { method: "GET" });
    expect(seen.length).toBe(2);
    expect(seen[1]?.url).toBe("http://192.168.1.20:8766/v1/inbox");
    expect(seen[1]?.headers.get(TAILNET_SECRET_HEADER)).toBeNull();
  });

  test("fails immediately with TailnetNodeError.nodeOff when node is off", async () => {
    const h = makeHarness();
    let fetchCalls = 0;
    const routedFetch = createTailnetFetch({
      node: h.manager,
      systemFetch: async () => {
        fetchCalls += 1;
        return new Response("ok");
      },
    });

    try {
      await routedFetch("https://mac.example.ts.net/v1/inbox", { method: "GET" });
      expect.unreachable("should have thrown nodeOff");
    } catch (error) {
      expect(error).toBeInstanceOf(TailnetNodeError);
      expect((error as TailnetNodeError).kind).toBe("nodeOff");
      expect((error as TailnetNodeError).message).toBe(TAILNET_WORDS.nodeOff("mac.example.ts.net"));
    }
    expect(fetchCalls).toBe(0);
  });

  test("recovers and retries once on a network error after a path change", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);
    h.manager.networkPathChanged();

    let attempts = 0;
    const routedFetch = createTailnetFetch({
      node: h.manager,
      systemFetch: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("connection reset");
        return new Response(JSON.stringify({ items: [] }), { status: 200 });
      },
    });

    const response = await routedFetch("https://mac.example.ts.net/v1/inbox", { method: "GET" });
    expect(response.status).toBe(200);
    expect(attempts).toBe(2);
    expect(h.backend.started.length).toBe(2);
  });

  test("retries without restarting when the failure belonged to an older session epoch", async () => {
    const h = makeHarness();
    await h.manager.setEnabled(true);

    let attempts = 0;
    const routedFetch = createTailnetFetch({
      node: h.manager,
      systemFetch: async () => {
        attempts += 1;
        if (attempts === 1) {
          // Path changed while the first request was in flight on the old session.
          h.manager.networkPathChanged();
          throw new Error("stale connection");
        }
        return new Response("ok", { status: 200 });
      },
    });

    const response = await routedFetch("https://mac.example.ts.net/v1/inbox", { method: "GET" });
    expect(response.status).toBe(200);
    expect(attempts).toBe(2);
    expect(h.backend.started.length).toBe(1);
  });
});

describe("PollingTailnetBackend", () => {
  test("polls status at 400 ms while starting and 2 s while running, ignoring stale generations", async () => {
    const clock = new TestClock();
    const statuses: NativeTailnetStatus[] = [
      { backendState: "Starting" },
      { backendState: "NeedsLogin", authUrl: "https://login.tailscale.com/a/xyz" },
      { backendState: "Running", tailnet: "example.ts.net" },
    ];
    let index = 0;
    let stopCalls = 0;
    let dropCalls = 0;

    const native: NativeTailnetModule = {
      start: async () => ({ proxyUrl: "http://127.0.0.1:42000", secret: "s1" }),
      status: async () => statuses[Math.min(index++, statuses.length - 1)] ?? { backendState: "Stopped" },
      stop: async () => {
        stopCalls += 1;
      },
      logOut: async () => undefined,
      dropSession: async () => {
        dropCalls += 1;
      },
    };

    const backend = new PollingTailnetBackend(native, { pause: clock.pause });
    const seen: TailnetNodeState[] = [];
    backend.onStateChange = (state) => seen.push(state);

    await backend.start({ hostname: "operad-test", controlUrl: DEFAULT_CONTROL_URL });
    await clock.waitForPauseEndingAt(clock.now() + STATUS_POLL_STARTING_MS);
    expect(seen).toEqual([{ state: "stopped" }]);

    clock.advance(STATUS_POLL_STARTING_MS);
    await clock.waitForPauseEndingAt(clock.now() + STATUS_POLL_STARTING_MS);
    expect(seen).toEqual([
      { state: "stopped" },
      { state: "needsLogin", loginUrl: "https://login.tailscale.com/a/xyz" },
    ]);

    clock.advance(STATUS_POLL_STARTING_MS);
    await clock.waitForPauseEndingAt(clock.now() + STATUS_POLL_RUNNING_MS);
    expect(seen.at(-1)).toEqual({ state: "running", tailnet: "example.ts.net" });

    backend.dropSession();
    expect(dropCalls).toBe(1);
    await backend.stop();
    expect(stopCalls).toBe(2);
    expect(seen.at(-1)).toEqual({ state: "stopped" });
  });

  test("reports async start error and stops polling", async () => {
    const clock = new TestClock();
    const native: NativeTailnetModule = {
      start: async () => ({ proxyUrl: "http://127.0.0.1:42001", secret: "s2" }),
      status: async () => ({ backendState: "Stopped", error: "control plane unreachable" }),
      stop: async () => undefined,
      logOut: async () => undefined,
      dropSession: async () => undefined,
    };

    const backend = new PollingTailnetBackend(native, { pause: clock.pause });
    const failures: string[] = [];
    const seen: TailnetNodeState[] = [];
    backend.onStartFailure = (msg) => failures.push(msg);
    backend.onStateChange = (state) => seen.push(state);

    await backend.start({ hostname: "operad-test", controlUrl: DEFAULT_CONTROL_URL });
    await Promise.resolve();
    await Promise.resolve();

    expect(failures).toEqual(["control plane unreachable"]);
    expect(seen.at(-1)).toEqual({ state: "stopped" });
    expect(clock.deadlines()).toEqual([]);
  });
});

describe("the node's words follow the language", () => {
  test("a state word and the two errors are in Chinese when the words are", () => {
    setWordsLanguage("zh-Hans");
    try {
      expect(tailnetStateText({ state: "stopped" })).toBe("已停止");
      expect(tailnetStateText({ state: "needsLogin" })).toBe("需要登录");
      expect(tailnetStateText({ state: "running" })).toBe("运行中");
      expect(TailnetNodeError.nodeOff("mac.example.ts.net").message).toBe("tailnet 节点已关闭，无法连接 mac.example.ts.net");
      expect(TailnetNodeError.notRunning().message).toBe("tailnet 节点未运行");
    } finally {
      setWordsLanguage("en");
    }
    expect(tailnetStateText({ state: "running" })).toBe("running");
  });
});
