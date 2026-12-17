import type { UpdateState } from "../shared/host";
import { messageOf } from "../shared/host";

/** Splits a version into its numbers and prerelease; anything else is not comparable. */
function parseVersion(version: string): { nums: number[]; pre: string } | undefined {
	const match = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/.exec(version.trim());
	if (match === null || match[1] === undefined) return undefined;
	return { nums: match[1].split(".").map(Number), pre: match[2] ?? "" };
}

/** Negative, zero or positive as `a` is older than, the same as, or newer than `b`; undefined when either is unreadable. */
export function compareVersions(a: string, b: string): number | undefined {
	const x = parseVersion(a);
	const y = parseVersion(b);
	if (x === undefined || y === undefined) return undefined;
	for (let index = 0; index < Math.max(x.nums.length, y.nums.length); index++) {
		const diff = (x.nums[index] ?? 0) - (y.nums[index] ?? 0);
		if (diff !== 0) return diff;
	}
	if (x.pre === y.pre) return 0;
	if (x.pre === "") return 1;
	if (y.pre === "") return -1;
	return x.pre < y.pre ? -1 : 1;
}


/** How often a stable build checks for an update. */
export const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;

/** The part of Electrobun's update information the shell uses. */
export interface UpdateInfo {
	readonly version: string;
	readonly updateAvailable: boolean;
	readonly updateReady: boolean;
	readonly error: string;
}

/** What the updater answers; a test passes a fake. */
export interface UpdatePort {
	readonly channel: () => Promise<string>;
	readonly version: () => Promise<string>;
	readonly check: () => Promise<UpdateInfo>;
	readonly download: () => Promise<void>;
	readonly apply: () => Promise<void>;
	/** The updater's state after a check or a download. */
	readonly info: () => UpdateInfo;
}

/** Calls `tick` every `ms` until the returned function is called; a test passes a fake. */
export type UpdateSchedule = (ms: number, tick: () => void) => () => void;

export interface UpdateOptions {
	readonly port: UpdatePort;
	/** The clock of the checks; by default an interval. */
	readonly schedule?: UpdateSchedule;
	/** Called with every state the interface may show; the shell sends it to the window. */
	readonly onChange?: (state: UpdateState) => void;
	/** Where a failure goes; by default the app's log. */
	readonly log?: (line: string) => void;
}

const realSchedule: UpdateSchedule = (ms, tick) => {
	const id = setInterval(tick, ms);
	return () => clearInterval(id);
};

const realLog = (line: string): void => {
	console.log(line);
};

/**
 * The app's checks for a new version. A stable build checks at start and every
 * six hours, downloads a newer version, and leaves it ready; it never applies
 * an update by itself. A dev build never checks. A failure is only logged.
 */
export class Updates {
	private status: UpdateState = { state: "idle", version: "" };
	private initializing: Promise<void> | undefined;
	private checking: Promise<UpdateState> | undefined;
	private stopSchedule: (() => void) | undefined;
	private started = false;
	private dev = false;

	constructor(private readonly options: UpdateOptions) {}

	/** The current version and whether an update waits; reads the app's info once. */
	async state(): Promise<UpdateState> {
		await this.initialize();
		return this.status;
	}

	/** Checks now, schedules the next checks, and answers the first check. */
	async start(): Promise<UpdateState> {
		await this.initialize();
		if (this.dev) return this.status;
		if (!this.started) {
			this.started = true;
			this.stopSchedule = (this.options.schedule ?? realSchedule)(UPDATE_CHECK_MS, () => {
				void this.check().catch((error: unknown) => {
					this.log(`update: check failed: ${messageOf(error)}`);
				});
			});
		}
		return this.check();
	}

	/** One check and, when the release is newer, its download. */
	async check(): Promise<UpdateState> {
		await this.initialize();
		if (this.dev) return this.status;
		if (this.checking !== undefined) return this.checking;
		const operation = this.checkOperation();
		this.checking = operation;
		try {
			return await operation;
		} finally {
			if (this.checking === operation) this.checking = undefined;
		}
	}

	/** Applies the prepared update and relaunches; only a person's Restart calls it. */
	async restart(): Promise<void> {
		await this.initialize();
		if (this.status.state !== "ready") return;
		try {
			await this.options.port.apply();
		} catch (error) {
			this.log(`update: restart failed: ${messageOf(error)}`);
		}
	}

	/** Stops the checks; the app does not need it, a test does. */
	stop(): void {
		this.stopSchedule?.();
		this.stopSchedule = undefined;
		this.started = false;
	}

	private async initialize(): Promise<void> {
		this.initializing ??= this.readLocalInfo();
		await this.initializing;
	}

	private async readLocalInfo(): Promise<void> {
		try {
			const [channel, version] = await Promise.all([
				this.options.port.channel(),
				this.options.port.version(),
			]);
			this.dev = channel === "dev";
			this.set(this.dev ? { state: "idle", version, dev: true } : { state: "idle", version });
		} catch (error) {
			this.log(`update: the app's version could not be read: ${messageOf(error)}`);
		}
	}

	private async checkOperation(): Promise<UpdateState> {
		let found: UpdateInfo;
		try {
			found = await this.options.port.check();
		} catch (error) {
			this.log(`update: check failed: ${messageOf(error)}`);
			return this.status;
		}
		if (found.error !== "") {
			this.log(`update: check failed: ${found.error}`);
			return this.status;
		}
		const current = this.currentVersion();
		const order = current === "" ? undefined : compareVersions(found.version, current);
		if (!found.updateAvailable || found.version === "" || order === undefined || order <= 0) {
			// A check that finds nothing newer does not take away an update that waits.
			if (this.status.state !== "ready") this.set({ state: "up-to-date", version: current });
			return this.status;
		}
		if (found.updateReady) {
			this.set({ state: "ready", version: current, next: found.version });
			return this.status;
		}
		try {
			await this.options.port.download();
		} catch (error) {
			this.log(`update: download failed: ${messageOf(error)}`);
			return this.status;
		}
		const downloaded = this.options.port.info();
		if (downloaded.error !== "") {
			this.log(`update: download failed: ${downloaded.error}`);
			return this.status;
		}
		if (downloaded.updateReady && downloaded.version !== "") {
			this.set({ state: "ready", version: current, next: downloaded.version });
		}
		return this.status;
	}

	private currentVersion(): string {
		return this.status.version;
	}

	private set(next: UpdateState): void {
		this.status = next;
		try {
			this.options.onChange?.(next);
		} catch (error) {
			this.log(`update: the window could not be told: ${messageOf(error)}`);
		}
	}

	private log(line: string): void {
		(this.options.log ?? realLog)(line);
	}
}
