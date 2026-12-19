/**
 * The embedded tailnet node's logic: states, words, hostname, address
 * classification, foreground/background lifecycle, network-change recovery,
 * and fetch routing over the native loopback forwarder.
 *
 * Ported from ios/Operad/Tailscale/ so the phone app shares its logic in
 * TypeScript with bun:test tests and an injected clock.
 */
import { messageOf } from "./host";
import type { Fetch } from "./request";
import { TAILNET_WORDS } from "./words";

/** The HTTP headers that carry the per-node proxy secret and upstream origin to the loopback forwarder. */
export const TAILNET_SECRET_HEADER = "x-operad-tailnet-secret";
export const TAILNET_TARGET_HEADER = "x-operad-tailnet-target";

/** Default Tailscale control plane URL. */
export const DEFAULT_CONTROL_URL = "https://controlplane.tailscale.com";

/** A login opened this recently keeps the node waiting through a background trip (10 minutes). */
export const LOGIN_GRACE_MS = 10 * 60 * 1000;

/** How long a failed request waits for a restarted node to report running (10 seconds). */
export const NETWORK_RECOVERY_WAIT_MS = 10_000;

/** How long a foreground request waits for an enabled node that is starting or recovering (10 seconds). */
export const FOREGROUND_WAIT_MS = 10_000;

/** How long a path change may turn a later failed request into a restart (60 seconds). */
export const NETWORK_RECOVERY_WINDOW_MS = 60_000;

/** Status poll cadence before and after the node reaches running. */
export const STATUS_POLL_STARTING_MS = 400;
export const STATUS_POLL_RUNNING_MS = 2_000;

/** The state the Settings row shows: the three states a person acts on. */
export type TailnetNodeState =
  | { readonly state: "stopped" }
  | { readonly state: "needsLogin"; readonly loginUrl?: string | undefined }
  | { readonly state: "running"; readonly tailnet?: string | undefined };

export function tailnetStateIsRunning(state: TailnetNodeState): boolean {
  return state.state === "running";
}

export function tailnetStateLoginUrl(state: TailnetNodeState): string | undefined {
  return state.state === "needsLogin" ? state.loginUrl : undefined;
}

export function tailnetStateEquals(a: TailnetNodeState, b: TailnetNodeState): boolean {
  if (a.state !== b.state) return false;
  if (a.state === "needsLogin" && b.state === "needsLogin") return a.loginUrl === b.loginUrl;
  if (a.state === "running" && b.state === "running") return a.tailnet === b.tailnet;
  return true;
}

/** The three words shown under the tailnet node's title (ADR 0002 D2). */
export function tailnetStateText(state: TailnetNodeState): string {
  switch (state.state) {
    case "stopped":
      return TAILNET_WORDS.stopped;
    case "needsLogin":
      return TAILNET_WORDS.needsLogin;
    case "running":
      return TAILNET_WORDS.running;
  }
}

/** Maps libtailscale's BackendState to the three UI states; returns undefined for transient states. */
export function mapBackendStatus(raw: {
  readonly backendState: string;
  readonly authUrl?: string | undefined;
  readonly tailnet?: string | undefined;
}): TailnetNodeState | undefined {
  switch (raw.backendState) {
    case "Running":
      return raw.tailnet !== undefined && raw.tailnet.length > 0
        ? { state: "running", tailnet: raw.tailnet }
        : { state: "running" };
    case "NeedsLogin":
    case "NeedsMachineAuth": {
      const url = raw.authUrl !== undefined && isValidHttpUrl(raw.authUrl) ? raw.authUrl : undefined;
      return url !== undefined ? { state: "needsLogin", loginUrl: url } : { state: "needsLogin" };
    }
    case "Stopped":
      return { state: "stopped" };
    default:
      // NoState and Starting keep the row on its previous word.
      return undefined;
  }
}

function isValidHttpUrl(text: string): boolean {
  try {
    const parsed = new URL(text);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Why the node could not start or carry a request. */
export type TailnetNodeErrorKind = "nodeOff" | "notRunning";

export class TailnetNodeError extends Error {
  readonly kind: TailnetNodeErrorKind;
  readonly host?: string | undefined;

  private constructor(kind: TailnetNodeErrorKind, message: string, host?: string) {
    super(message);
    this.name = "TailnetNodeError";
    this.kind = kind;
    this.host = host;
  }

  static nodeOff(host: string): TailnetNodeError {
    return new TailnetNodeError("nodeOff", TAILNET_WORDS.nodeOff(host), host);
  }

  static notRunning(): TailnetNodeError {
    return new TailnetNodeError("notRunning", TAILNET_WORDS.notRunning);
  }
}

/**
 * The node's hostname: `operad-` plus the device's name, lowercased and
 * reduced to a DNS label (ASCII letters, digits and single hyphens, at most 63
 * bytes). A name with nothing usable left falls back to `iphone`.
 */
export function tailnetHostname(deviceName: string): string {
  const prefix = "operad-";
  const fallback = "iphone";
  const maxLength = 63;
  let body = "";
  let lastWasHyphen = false;
  for (const ch of deviceName.toLowerCase()) {
    const code = ch.charCodeAt(0);
    const isLetter = code >= 97 && code <= 122;
    const isDigit = code >= 48 && code <= 57;
    if (isLetter || isDigit) {
      body += ch;
      lastWasHyphen = false;
    } else if (body.length > 0 && !lastWasHyphen) {
      body += "-";
      lastWasHyphen = true;
    }
  }
  while (body.endsWith("-")) body = body.slice(0, -1);
  if (body.length === 0) body = fallback;
  const room = maxLength - prefix.length;
  if (body.length > room) {
    body = body.slice(0, room);
    while (body.endsWith("-")) body = body.slice(0, -1);
  }
  return prefix + body;
}

function stripBracketsAndTrailingDots(host: string): string {
  let name = host.toLowerCase();
  if (name.startsWith("[") && name.endsWith("]")) {
    name = name.slice(1, -1);
  }
  while (name.endsWith(".")) name = name.slice(0, -1);
  return name;
}

function parseIpv4(host: string): number | undefined {
  const parts = host.split(".");
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (part.length === 0 || !/^\d+$/.test(part)) return undefined;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return undefined;
    value = ((value << 8) | octet) >>> 0;
  }
  return value;
}

function parseIpv6Bytes(host: string): Uint8Array | undefined {
  if (!host.includes(":")) return undefined;
  const zoneIndex = host.indexOf("%");
  const clean = zoneIndex >= 0 ? host.slice(0, zoneIndex) : host;
  const halves = clean.split("::");
  if (halves.length > 2) return undefined;

  const parseGroups = (segment: string): number[] | undefined => {
    if (segment.length === 0) return [];
    const tokens = segment.split(":");
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token === undefined || token.length === 0) return undefined;
      if (token.includes(".")) {
        if (i !== tokens.length - 1) return undefined;
        const v4 = parseIpv4(token);
        if (v4 === undefined) return undefined;
        groups.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (token.length > 4 || !/^[0-9a-f]+$/i.test(token)) return undefined;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  const left = parseGroups(halves[0] ?? "");
  if (left === undefined) return undefined;
  let groups: number[];
  if (halves.length === 1) {
    if (left.length !== 8) return undefined;
    groups = left;
  } else {
    const right = parseGroups(halves[1] ?? "");
    if (right === undefined) return undefined;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return undefined;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  }
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    const g = groups[i] ?? 0;
    bytes[i * 2] = (g >>> 8) & 0xff;
    bytes[i * 2 + 1] = g & 0xff;
  }
  return bytes;
}

/** Whether `host` is a Tailscale IPv4 (`100.64.0.0/10`) or IPv6 (`fd7a:115c:a1e0::/48`) address. */
export function isTailscaleHost(host: string): boolean {
  const name = stripBracketsAndTrailingDots(host);
  if (name.length === 0) return false;
  if (name.includes(":")) {
    const bytes = parseIpv6Bytes(name);
    if (bytes === undefined) return false;
    return (
      bytes[0] === 0xfd &&
      bytes[1] === 0x7a &&
      bytes[2] === 0x11 &&
      bytes[3] === 0x5c &&
      bytes[4] === 0xa1 &&
      bytes[5] === 0xe0
    );
  }
  const v4 = parseIpv4(name);
  if (v4 === undefined) return false;
  return ((v4 & 0xffc0_0000) >>> 0) === 0x6440_0000;
}

/** Whether `url` names a server on the tailnet (`.ts.net`, `100.64.0.0/10`, or `fd7a:115c:a1e0::/48`). */
export function isTailnetUrl(url: string | URL): boolean {
  let parsed: URL;
  try {
    parsed = typeof url === "string" ? new URL(url) : url;
  } catch {
    return false;
  }
  const name = stripBracketsAndTrailingDots(parsed.hostname);
  if (name.length === 0) return false;
  return name.endsWith(".ts.net") || isTailscaleHost(name);
}

/** Whether a request is a chat's live event stream (SSE Accept header or `/events` path). */
export function isStreamRequest(url: string, init?: RequestInit): boolean {
  if (init?.headers !== undefined) {
    const headers = new Headers(init.headers);
    const accept = headers.get("accept");
    if (accept !== null && accept.toLowerCase().includes("text/event-stream")) {
      return true;
    }
  }
  try {
    return new URL(url).pathname.endsWith("/events");
  } catch {
    return false;
  }
}

/** What a backend needs to bring one node up. */
export interface TailnetNodeConfiguration {
  readonly hostname: string;
  readonly controlUrl: string;
}

/** The local loopback forwarder endpoint and its per-node secret. */
export interface TailnetProxyInfo {
  readonly proxyUrl: string;
  readonly secret: string;
}

/** One tailnet node behind the Settings row. */
export interface TailnetNodeBackend {
  onStateChange?: (state: TailnetNodeState) => void;
  onStartFailure?: (message: string) => void;
  start(configuration: TailnetNodeConfiguration): Promise<void>;
  stop(): Promise<void>;
  logOut(): Promise<void>;
  proxy(): Promise<TailnetProxyInfo>;
  dropSession(): void;
}

/** What the phone's network path is, as far as the tailnet node goes. */
export interface NetworkPathSnapshot {
  readonly isOnWifi: boolean;
  readonly epoch: number;
  readonly isKnown: boolean;
}

export function networkSnapshotEquals(a: NetworkPathSnapshot | undefined, b: NetworkPathSnapshot | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.isOnWifi === b.isOnWifi && a.epoch === b.epoch && a.isKnown === b.isKnown;
}

/** A source of the phone's network path changes. */
export interface NetworkPathSource {
  readonly current: NetworkPathSnapshot;
  addObserver(observer: (snapshot: NetworkPathSnapshot) => void): () => void;
}

/** Injected pause function; tests pass a fake clock's pause. */
export type PauseFn = (ms: number, signal?: AbortSignal) => Promise<void>;

export const defaultPause: PauseFn = (ms, signal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted === true || ms <= 0) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export interface TailnetNodeManagerOptions {
  readonly hostname: string;
  readonly backend: TailnetNodeBackend;
  readonly readEnabled: () => boolean;
  readonly writeEnabled: (enabled: boolean) => void;
  readonly now?: () => number;
  readonly pause?: PauseFn;
  readonly presentLogin?: (url: string) => void;
  readonly dismissLogin?: () => void;
  readonly controlUrl?: string;
  readonly network?: NetworkPathSource;
  readonly startWaitMs?: number;
}

/** What routing a request needs from the tailnet node. */
export interface TailnetDialing {
  readonly isRunning: boolean;
  waitForRunning(options?: { readonly allowsBackground?: boolean; readonly signal?: AbortSignal }): Promise<boolean>;
  nodeProxyWithEpoch(): Promise<{ readonly proxy: TailnetProxyInfo; readonly epoch: number }>;
  recoverAfterNetworkChange(failedEpoch?: number): Promise<boolean>;
  nodeRequestSucceeded(epoch?: number): void;
  addSessionDropObserver(observer: () => void): () => void;
}

/**
 * The Settings row's behavior: off unless the person turned it on, started in
 * the foreground, stopped in the background unless a chat stream was open, and
 * off with its state removed after a log-out.
 *
 * A request that waits for the node does not poll: it wakes when the manager's
 * state changes or when the injected `pause` ends.
 */
export class TailnetNodeManager implements TailnetDialing {
  readonly hostname: string;

  private readonly backend: TailnetNodeBackend;
  private readonly writeEnabled: (enabled: boolean) => void;
  private readonly now: () => number;
  private readonly pause: PauseFn;
  private readonly presentLogin: (url: string) => void;
  private readonly dismissLogin: () => void;
  private readonly controlUrl: string;
  private readonly startWaitMs: number;
  private readonly unsubscribeNetwork: (() => void) | undefined;

  private _isEnabled: boolean;
  private _state: TailnetNodeState = { state: "stopped" };
  private _lastStartMs: number | undefined;
  private _message: string | undefined;
  private _isStarting = false;
  private _isActive = true;
  private _foregroundStartPending = false;
  private _lastNetworkSnapshot: NetworkPathSnapshot | undefined;

  private startedAt: number | undefined;
  private wantsRunning = false;
  private activeElapsedMs = 0;
  private activeStartedAt: number | undefined;
  private backgroundGeneration = 0;
  private keptRunningInBackground = false;
  private openedLoginUrl: string | undefined;
  private loginOpenedAt: number | undefined;
  private isLoginPresented = false;
  private stopPromise: Promise<void> | undefined;
  private startPromise: Promise<boolean> | undefined;
  private pendingNetworkRecoveryAt: number | undefined;
  private sessionEpoch = 0;
  private recoveryPromise: Promise<boolean> | undefined;
  private isRecovering = false;

  private readonly stateListeners = new Set<() => void>();
  private readonly sessionDropObservers = new Set<() => void>();

  constructor(options: TailnetNodeManagerOptions) {
    this.hostname = options.hostname;
    this.backend = options.backend;
    this.writeEnabled = options.writeEnabled;
    this.now = options.now ?? Date.now;
    this.pause = options.pause ?? defaultPause;
    this.presentLogin = options.presentLogin ?? (() => undefined);
    this.dismissLogin = options.dismissLogin ?? (() => undefined);
    this.controlUrl = options.controlUrl ?? DEFAULT_CONTROL_URL;
    this.startWaitMs = options.startWaitMs ?? FOREGROUND_WAIT_MS;
    this._isEnabled = options.readEnabled();
    this._lastNetworkSnapshot = options.network?.current;

    this.backend.onStateChange = (state) => this.apply(state);
    this.backend.onStartFailure = (description) => this.startFailed(description);
    this.unsubscribeNetwork = options.network?.addObserver((snapshot) => {
      this.networkSnapshotReceived(snapshot);
    });
  }

  dispose(): void {
    this.unsubscribeNetwork?.();
    this.stateListeners.clear();
    this.sessionDropObservers.clear();
  }

  get isEnabled(): boolean {
    return this._isEnabled;
  }

  get state(): TailnetNodeState {
    return this._state;
  }

  get isRunning(): boolean {
    return tailnetStateIsRunning(this._state);
  }

  get loginUrl(): string | undefined {
    return tailnetStateLoginUrl(this._state);
  }

  get stateText(): string {
    return tailnetStateText(this._state);
  }

  get tailnetName(): string | undefined {
    return this._state.state === "running" ? this._state.tailnet : undefined;
  }

  get message(): string | undefined {
    return this._message;
  }

  get lastStartMs(): number | undefined {
    return this._lastStartMs;
  }

  get isStarting(): boolean {
    return this._isStarting;
  }

  get isActive(): boolean {
    return this._isActive;
  }

  get foregroundStartPending(): boolean {
    return this._foregroundStartPending;
  }

  get lastNetworkSnapshot(): NetworkPathSnapshot | undefined {
    return this._lastNetworkSnapshot;
  }

  /** Subscribes to any change in state, message, enabled, active or start status. */
  subscribe(listener: () => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  addSessionDropObserver(observer: () => void): () => void {
    this.sessionDropObservers.add(observer);
    return () => {
      this.sessionDropObservers.delete(observer);
    };
  }

  private notify(): void {
    for (const listener of [...this.stateListeners]) {
      listener();
    }
  }

  // -- The person's choices --

  /** The row's switch. Off stops the node and keeps its state; logging out forgets it. */
  async setEnabled(enabled: boolean): Promise<void> {
    this._isEnabled = enabled;
    this.writeEnabled(enabled);
    this.notify();
    if (enabled) {
      await this.start();
    } else {
      await this.stop();
    }
  }

  /**
   * The app came to the foreground. An enabled node starts again unless it kept
   * running because a stream was open; a node that stayed up has its stale
   * session dropped and recovery armed.
   */
  async enteredForeground(): Promise<void> {
    this.setActive(true);
    if (this._isEnabled && (this.stopPromise !== undefined || this._state.state === "stopped")) {
      this._foregroundStartPending = true;
      this.notify();
    }
    if (this.keptRunningInBackground && this.isRunning) {
      this.dropSessionAndArmRecovery();
    }
    this.keptRunningInBackground = false;

    if (this.stopPromise !== undefined) {
      await this.stopPromise;
    }
    if (!this._isActive) {
      this._foregroundStartPending = false;
      this.notify();
      return;
    }
    if (this._isEnabled && this._state.state === "stopped") {
      await this.start();
      this._foregroundStartPending = false;
      this.notify();
    } else {
      this._foregroundStartPending = false;
      this.notify();
      this.openLoginIfNeeded();
    }
  }

  /**
   * The app went to the background. The node stays up only when a chat stream
   * was open in the foreground (or during the short login grace window);
   * otherwise it stops and the enabled choice stays stored.
   */
  async enteredBackground(streamOpen: boolean): Promise<void> {
    this.setActive(false);
    this._foregroundStartPending = false;
    this.notify();
    if (streamOpen) {
      this.keptRunningInBackground = this.isRunning;
      return;
    }
    this.keptRunningInBackground = false;
    if (
      this.loginUrl !== undefined &&
      this.loginOpenedAt !== undefined &&
      this.now() - this.loginOpenedAt < LOGIN_GRACE_MS
    ) {
      return;
    }
    await this.stop();
  }

  /** Pairing is gone (Unpair or 401): stop the node, keep the stored enabled choice. */
  async stopForUnpair(): Promise<void> {
    await this.stop();
  }

  /** Forgets the node: stops it, logs it out and deletes its state directory. */
  async logOut(): Promise<void> {
    const wasWaiting = this.loginUrl !== undefined;
    this._isEnabled = false;
    this.wantsRunning = false;
    this.clearNetworkRecovery();
    this.writeEnabled(false);
    this.notify();
    await this.backend.logOut();
    this._state = { state: "stopped" };
    if (wasWaiting) this.dismissLoginIfPresented();
    this.startedAt = undefined;
    this._lastStartMs = undefined;
    this.openedLoginUrl = undefined;
    this.loginOpenedAt = undefined;
    this.notify();
  }

  /** Opens the Tailscale login page again after the person dismissed it. */
  openLoginPage(): void {
    const url = this.loginUrl;
    if (url === undefined) return;
    this.openedLoginUrl = url;
    this.loginOpenedAt = this.now();
    this.isLoginPresented = true;
    this.presentLogin(url);
  }

  // -- Network changes --

  private networkSnapshotReceived(snapshot: NetworkPathSnapshot): void {
    const previous = this._lastNetworkSnapshot;
    this._lastNetworkSnapshot = snapshot;
    this.notify();
    if (previous === undefined) return;
    if (!previous.isKnown && snapshot.isKnown) return;
    if (networkSnapshotEquals(snapshot, previous)) return;
    this.networkPathChanged();
  }

  /**
   * The phone's network path changed. With the node up and the app active, drop
   * the session cached on the old path; the node is only restarted if a request
   * still fails.
   */
  networkPathChanged(): void {
    if (!this._isActive || !this._isEnabled) return;
    if (this.loginUrl !== undefined) return;
    if (this.stopPromise !== undefined && this.recoveryPromise === undefined) return;
    if (!this.isRunning && !this._isStarting && this.recoveryPromise === undefined) return;
    this.dropSessionAndArmRecovery();
  }

  private dropSessionAndArmRecovery(): void {
    this.sessionEpoch += 1;
    this.backend.dropSession();
    this.armNetworkRecovery();
    for (const observer of [...this.sessionDropObservers]) {
      observer();
    }
    this.notify();
  }

  private setActive(active: boolean): void {
    if (active === this._isActive) return;
    const at = this.now();
    if (active) {
      this._isActive = true;
      this.activeStartedAt = at;
    } else {
      if (this.activeStartedAt !== undefined) {
        this.activeElapsedMs += Math.max(0, at - this.activeStartedAt);
      }
      this.activeStartedAt = undefined;
      this._isActive = false;
      this.backgroundGeneration += 1;
    }
    this.notify();
  }

  private activeTimeMs(): number {
    if (this._isActive && this.activeStartedAt !== undefined) {
      return this.activeElapsedMs + Math.max(0, this.now() - this.activeStartedAt);
    }
    return this.activeElapsedMs;
  }

  private hasPendingNetworkRecovery(): boolean {
    if (this.pendingNetworkRecoveryAt === undefined) return false;
    if (this.now() - this.pendingNetworkRecoveryAt < NETWORK_RECOVERY_WINDOW_MS) return true;
    this.pendingNetworkRecoveryAt = undefined;
    return false;
  }

  private armNetworkRecovery(): void {
    this.pendingNetworkRecoveryAt = this.now();
  }

  private clearNetworkRecovery(): void {
    this.pendingNetworkRecoveryAt = undefined;
  }

  /**
   * A request through the node failed. A failure from a session built before a
   * path change retries on the fresh session; a failure on the current session
   * restarts the same node once (keeping its login and showing no login sheet).
   */
  async recoverAfterNetworkChange(failedEpoch?: number): Promise<boolean> {
    if (this.recoveryPromise !== undefined) {
      await this.recoveryPromise;
      return this.isRunning;
    }
    if (failedEpoch !== undefined && failedEpoch < this.sessionEpoch && this.isRunning) {
      return true;
    }
    if (!this._isActive || !this._isEnabled || !this.hasPendingNetworkRecovery()) return false;
    if (this.loginUrl !== undefined) {
      this.clearNetworkRecovery();
      return false;
    }
    if (this.stopPromise !== undefined || this._isStarting || !this.isRunning) return false;
    this.clearNetworkRecovery();
    const promise = this.performNetworkRecovery();
    this.recoveryPromise = promise;
    this.notify();
    try {
      await promise;
    } finally {
      this.recoveryPromise = undefined;
      this.notify();
    }
    return this.isRunning;
  }

  /** A request through the node succeeded; clear pending recovery if it belongs to the current epoch. */
  nodeRequestSucceeded(epoch?: number): void {
    if (epoch !== undefined && epoch < this.sessionEpoch) return;
    if (this.recoveryPromise !== undefined) return;
    this.clearNetworkRecovery();
  }

  /** The loopback proxy info and current session epoch while running. */
  async nodeProxyWithEpoch(): Promise<{ readonly proxy: TailnetProxyInfo; readonly epoch: number }> {
    if (!this.isRunning) throw TailnetNodeError.nodeOff(this.hostname);
    const epoch = this.sessionEpoch;
    const proxy = await this.backend.proxy();
    return { proxy, epoch };
  }

  private get isWaitingForNode(): boolean {
    if (!this._isEnabled) return false;
    if (this.stopPromise !== undefined) return true;
    if (this.isRunning) return false;
    if (this._state.state === "needsLogin") return false;
    if (
      this._message !== undefined &&
      !this._isStarting &&
      this.startPromise === undefined &&
      this.recoveryPromise === undefined &&
      !this._foregroundStartPending
    ) {
      return false;
    }
    if (!this._isActive) return true;
    return (
      this._foregroundStartPending ||
      this.wantsRunning ||
      this._isStarting ||
      this.startPromise !== undefined ||
      this.recoveryPromise !== undefined ||
      this.isRecovering
    );
  }

  /**
   * Waits for an enabled node that the foreground is bringing up to reach
   * running, bounded by `startWaitMs` of active (foreground) time.
   */
  async waitForRunning(options: { readonly allowsBackground?: boolean; readonly signal?: AbortSignal } = {}): Promise<boolean> {
    const allowsBackground = options.allowsBackground ?? true;
    const signal = options.signal;
    if (this._isActive && this.activeStartedAt === undefined) {
      this.activeStartedAt = this.now();
    }
    const deadline = this.activeTimeMs() + this.startWaitMs;
    const generation = this.backgroundGeneration;
    while (true) {
      if (signal?.aborted === true) return false;
      if (!allowsBackground && (!this._isActive || this.backgroundGeneration !== generation)) {
        return false;
      }
      if (!this.isWaitingForNode) return this.isRunning;
      const remaining = deadline - this.activeTimeMs();
      if (remaining <= 0) return this.isRunning;
      await this.nextChange(this._isActive ? remaining : undefined, signal);
    }
  }

  private async performNetworkRecovery(): Promise<boolean> {
    if (!this._isEnabled || !this._isActive || !this.isRunning) return false;
    this.isRecovering = true;
    this.notify();
    try {
      this._state = { state: "stopped" };
      this.notify();
      await this.stop();
      if (!this._isEnabled || !this._isActive) return false;
      this.clearNetworkRecovery();
      const started = await this.start();
      if (!this._isEnabled || !this._isActive) return false;
      if (!started) {
        this.armNetworkRecovery();
        return false;
      }
      const deadline = this.now() + NETWORK_RECOVERY_WAIT_MS;
      while (!this.isRunning) {
        if (this.loginUrl !== undefined || this._message !== undefined || !this._isEnabled || !this._isActive) {
          if (this._message !== undefined && this._isEnabled && this._isActive) {
            this.armNetworkRecovery();
          }
          return false;
        }
        const remaining = deadline - this.now();
        if (remaining <= 0) {
          this.armNetworkRecovery();
          return false;
        }
        await this.nextChange(remaining, undefined);
      }
      return true;
    } finally {
      this.isRecovering = false;
      this.notify();
    }
  }

  /** Suspends until any state change, `ms` of the injected pause elapses, or `signal` aborts. */
  private nextChange(ms: number | undefined, signal: AbortSignal | undefined): Promise<void> {
    return new Promise<void>((resolve) => {
      if (signal?.aborted === true) {
        resolve();
        return;
      }
      let settled = false;
      const pauseAbort = new AbortController();

      const finish = (): void => {
        if (settled) return;
        settled = true;
        unsubscribe();
        signal?.removeEventListener("abort", finish);
        pauseAbort.abort();
        resolve();
      };

      const unsubscribe = this.subscribe(finish);
      signal?.addEventListener("abort", finish, { once: true });

      if (ms !== undefined) {
        void this.pause(ms, pauseAbort.signal).then(finish, finish);
      }
    });
  }

  // -- The node --

  private async start(): Promise<boolean> {
    if (this.stopPromise !== undefined) await this.stopPromise;
    if (!this._isEnabled) return false;
    this.wantsRunning = true;
    while (true) {
      if (this.stopPromise !== undefined) await this.stopPromise;
      if (!this._isEnabled || !this.wantsRunning) return false;
      if (this.startPromise !== undefined) {
        await this.startPromise;
        continue;
      }
      if (this._state.state !== "stopped") return this.isRunning;
      const promise = this.performStart().finally(() => {
        this.startPromise = undefined;
        this.notify();
      });
      this.startPromise = promise;
      this.notify();
      return await promise;
    }
  }

  private async performStart(): Promise<boolean> {
    if (!this._isEnabled || !this.wantsRunning || this._state.state !== "stopped") return false;
    this._isStarting = true;
    this.startedAt = this.now();
    this._lastStartMs = undefined;
    this._message = undefined;
    this.notify();
    try {
      await this.backend.start({
        hostname: this.hostname,
        controlUrl: this.controlUrl,
      });
      if (!this.wantsRunning) {
        await this.backend.stop();
        this._state = { state: "stopped" };
        this.startedAt = undefined;
        return false;
      }
      return true;
    } catch (error) {
      this._message = messageOf(error);
      this.clearNetworkRecovery();
      if (this.loginUrl !== undefined) this.dismissLoginIfPresented();
      this._state = { state: "stopped" };
      this.startedAt = undefined;
      return false;
    } finally {
      this._isStarting = false;
      this.notify();
    }
  }

  private async stop(): Promise<void> {
    if (this.stopPromise !== undefined) {
      await this.stopPromise;
      return;
    }
    const promise = this.performStop().finally(() => {
      this.stopPromise = undefined;
      this.notify();
    });
    this.stopPromise = promise;
    this.notify();
    await promise;
  }

  private async performStop(): Promise<void> {
    const wasWaiting = this.loginUrl !== undefined;
    this.wantsRunning = false;
    this.clearNetworkRecovery();
    this.sessionEpoch += 1;
    this.startedAt = undefined;
    this.notify();
    await this.backend.stop();
    this._state = { state: "stopped" };
    if (wasWaiting) this.dismissLoginIfPresented();
    this.openedLoginUrl = undefined;
    this.loginOpenedAt = undefined;
    this.notify();
  }

  private startFailed(description: string): void {
    if (!this.wantsRunning) return;
    this._message = description;
    this.clearNetworkRecovery();
    if (this.loginUrl !== undefined) this.dismissLoginIfPresented();
    this._state = { state: "stopped" };
    this.startedAt = undefined;
    this.notify();
  }

  private apply(next: TailnetNodeState): void {
    if (!this.wantsRunning && next.state !== "stopped") {
      this._state = { state: "stopped" };
      this.notify();
      void this.backend.stop();
      return;
    }
    const wasWaiting = this.loginUrl !== undefined;
    this._state = next;
    if (wasWaiting && tailnetStateLoginUrl(next) === undefined) {
      this.dismissLoginIfPresented();
    }
    switch (next.state) {
      case "running":
        if (this.startedAt !== undefined) {
          this._lastStartMs = this.now() - this.startedAt;
          this.startedAt = undefined;
        }
        break;
      case "needsLogin":
        this.openLoginIfNeeded();
        break;
      case "stopped":
        if (this.recoveryPromise === undefined && !this._isStarting) {
          this.clearNetworkRecovery();
        }
        if (!this._isStarting) {
          this.startedAt = undefined;
        }
        break;
    }
    this.notify();
  }

  private dismissLoginIfPresented(): void {
    if (!this.isLoginPresented) return;
    this.isLoginPresented = false;
    this.dismissLogin();
  }

  private openLoginIfNeeded(): void {
    const url = this.loginUrl;
    if (!this._isActive || this.isRecovering || url === undefined || url === this.openedLoginUrl) {
      return;
    }
    this.openedLoginUrl = url;
    this.loginOpenedAt = this.now();
    this.isLoginPresented = true;
    this.presentLogin(url);
  }
}

export interface TailnetFetchOptions {
  readonly systemFetch: Fetch;
  readonly node?: TailnetDialing | undefined;
  readonly waitForNode?: boolean;
  readonly allowsBackgroundWait?: boolean;
}

function abortError(): Error {
  const error = new Error("the request was aborted");
  error.name = "AbortError";
  return error;
}

/**
 * Builds a `Fetch` for `Session` that routes tailnet URLs through the app's
 * local loopback forwarder (adding the per-node secret and target origin
 * headers) and passes LAN/loopback URLs straight to the system `fetch`.
 *
 * On a transport failure for a tailnet URL, asks the node to recover after a
 * network change (retrying on a fresh session or restarting the node once) and
 * retries once when recovery succeeds.
 */
export function createTailnetFetch(options: TailnetFetchOptions): Fetch {
  const { systemFetch, node, waitForNode = true } = options;

  return async (url: string, init: RequestInit): Promise<Response> => {
    if (node === undefined || !isTailnetUrl(url)) {
      return systemFetch(url, init);
    }

    const parsed = new URL(url);
    const method = (init.method ?? "GET").toUpperCase();
    const allowsBackground = options.allowsBackgroundWait ?? (method === "GET" || method === "HEAD");
    const signal = init.signal ?? undefined;
    const isAborted = (): boolean => signal?.aborted === true;

    let lastEpoch: number | undefined;
    const sendOnce = async (): Promise<{ readonly response: Response; readonly epoch: number }> => {
      const running = waitForNode
        ? await node.waitForRunning({ allowsBackground, ...(signal === undefined ? {} : { signal }) })
        : node.isRunning;
      if (isAborted()) throw abortError();
      if (!running) throw TailnetNodeError.nodeOff(parsed.hostname);

      const { proxy, epoch } = await node.nodeProxyWithEpoch();
      lastEpoch = epoch;
      const base = proxy.proxyUrl.replace(/\/+$/, "");
      const headers = new Headers(init.headers);
      headers.set(TAILNET_SECRET_HEADER, proxy.secret);
      headers.set(TAILNET_TARGET_HEADER, parsed.origin);

      const response = await systemFetch(`${base}${parsed.pathname}${parsed.search}`, {
        ...init,
        headers,
      });
      return { response, epoch };
    };

    try {
      const result = await sendOnce();
      node.nodeRequestSucceeded(result.epoch);
      return result.response;
    } catch (error) {
      if (isAborted() || error instanceof TailnetNodeError) {
        throw error;
      }
      const recovered = await node.recoverAfterNetworkChange(lastEpoch);
      if (!recovered || isAborted()) {
        throw error;
      }
      const retried = await sendOnce();
      node.nodeRequestSucceeded(retried.epoch);
      return retried.response;
    }
  };
}

/** Raw status shape returned by the native nsh-tailnet module. */
export interface NativeTailnetStatus {
  readonly backendState: string;
  readonly authUrl?: string | null | undefined;
  readonly tailnet?: string | null | undefined;
  readonly error?: string | null | undefined;
}

/** Minimal interface matching the Rust `nsh-tailnet` module's exports. */
export interface NativeTailnetModule {
  start(hostname: string, controlUrl: string): Promise<TailnetProxyInfo>;
  status(): Promise<NativeTailnetStatus>;
  stop(): Promise<void>;
  logOut(): Promise<void>;
  dropSession(): Promise<void>;
}

/**
 * Adapts the native `nsh-tailnet` module into a `TailnetNodeBackend`, polling
 * status every 400 ms while starting and every 2 s while running (matching
 * `TailscaleKitNode.swift`), with generation guards so a stopped node never
 * speaks for a newer one.
 */
export class PollingTailnetBackend implements TailnetNodeBackend {
  onStateChange?: (state: TailnetNodeState) => void;
  onStartFailure?: (message: string) => void;

  private generation = 0;
  private currentProxy: TailnetProxyInfo | undefined;
  private pollAbort: AbortController | undefined;
  private readonly pause: PauseFn;

  constructor(
    private readonly native: NativeTailnetModule,
    options: { readonly pause?: PauseFn } = {},
  ) {
    this.pause = options.pause ?? defaultPause;
  }

  async start(configuration: TailnetNodeConfiguration): Promise<void> {
    await this.stop();
    const current = this.generation + 1;
    this.generation = current;
    const proxy = await this.native.start(configuration.hostname, configuration.controlUrl);
    if (this.generation !== current) {
      await this.native.stop().catch(() => undefined);
      return;
    }
    this.currentProxy = proxy;
    const abort = new AbortController();
    this.pollAbort = abort;
    void this.pollStatus(current, abort.signal);
  }

  async stop(): Promise<void> {
    this.generation += 1;
    this.currentProxy = undefined;
    this.pollAbort?.abort();
    this.pollAbort = undefined;
    await this.native.stop().catch(() => undefined);
    this.onStateChange?.({ state: "stopped" });
  }

  async logOut(): Promise<void> {
    this.generation += 1;
    this.currentProxy = undefined;
    this.pollAbort?.abort();
    this.pollAbort = undefined;
    await this.native.logOut().catch(() => undefined);
    this.onStateChange?.({ state: "stopped" });
  }

  async proxy(): Promise<TailnetProxyInfo> {
    const proxy = this.currentProxy;
    if (proxy === undefined) throw TailnetNodeError.notRunning();
    return proxy;
  }

  dropSession(): void {
    void this.native.dropSession().catch(() => undefined);
  }

  private async pollStatus(generation: number, signal: AbortSignal): Promise<void> {
    let lastPublished: TailnetNodeState | undefined;
    while (!signal.aborted && this.generation === generation) {
      let running = false;
      try {
        const raw = await this.native.status();
        if (signal.aborted || this.generation !== generation) return;
        if (raw.error !== undefined && raw.error !== null && raw.error.length > 0) {
          this.currentProxy = undefined;
          this.onStartFailure?.(raw.error);
          this.onStateChange?.({ state: "stopped" });
          return;
        }
        const mapped = mapBackendStatus({
          backendState: raw.backendState,
          authUrl: raw.authUrl ?? undefined,
          tailnet: raw.tailnet ?? undefined,
        });
        if (mapped !== undefined) {
          if (lastPublished === undefined || !tailnetStateEquals(mapped, lastPublished)) {
            lastPublished = mapped;
            this.onStateChange?.(mapped);
          }
          running = tailnetStateIsRunning(mapped);
        }
      } catch {
        // Node still starting or stopped; retry on next tick unless aborted.
        if (signal.aborted || this.generation !== generation) return;
      }
      await this.pause(running ? STATUS_POLL_RUNNING_MS : STATUS_POLL_STARTING_MS, signal);
    }
  }
}
