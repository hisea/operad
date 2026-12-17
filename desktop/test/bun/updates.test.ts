import { describe, expect, test } from "bun:test";
import type { UpdateState } from "../../src/shared/host";
import {
	Updates,
	UPDATE_CHECK_MS,
	type UpdateInfo,
	type UpdatePort,
	type UpdateSchedule,
} from "../../src/bun/updates";

const READY: UpdateInfo = {
	version: "0.6.3",
	updateAvailable: true,
	updateReady: true,
	error: "",
};
const AVAILABLE: UpdateInfo = {
	version: "0.6.3",
	updateAvailable: true,
	updateReady: false,
	error: "",
};
const NONE: UpdateInfo = {
	version: "0.6.2",
	updateAvailable: false,
	updateReady: false,
	error: "",
};

interface Fake {
	readonly port: UpdatePort;
	readonly calls: { checks: number; downloads: number; applies: number };
}

function fakePort(options: {
	readonly channel?: string;
	readonly version?: string;
	readonly check?: () => Promise<UpdateInfo>;
	readonly download?: () => Promise<void>;
}): Fake {
	const calls = { checks: 0, downloads: 0, applies: 0 };
	let info: UpdateInfo = NONE;
	const port: UpdatePort = {
		channel: async () => options.channel ?? "stable",
		version: async () => options.version ?? "0.6.2",
		check: async () => {
			calls.checks += 1;
			return options.check === undefined ? NONE : await options.check();
		},
		download: async () => {
			calls.downloads += 1;
			if (options.download !== undefined) await options.download();
			else info = READY;
		},
		apply: async () => {
			calls.applies += 1;
		},
		info: () => info,
	};
	return { port, calls };
}

function fakeSchedule(): {
	readonly schedule: UpdateSchedule;
	readonly calls: { readonly ms: number; readonly tick: () => void }[];
	readonly stopped: boolean;
} {
	const calls: { readonly ms: number; readonly tick: () => void }[] = [];
	let stopped = false;
	return {
		schedule: (ms, tick) => {
			calls.push({ ms, tick });
			return () => {
				stopped = true;
			};
		},
		calls,
		get stopped() {
			return stopped;
		},
	};
}

/** Lets every immediately resolved promise of a check run. */
async function flushed(): Promise<void> {
	for (let count = 0; count < 20; count += 1) await Promise.resolve();
}

function ready(states: readonly UpdateState[]): readonly UpdateState[] {
	return states.filter((state) => state.state === "ready");
}

describe("the update checks", () => {
	test("check at start and every six hours", async () => {
		const fake = fakePort({});
		const clock = fakeSchedule();
		const controller = new Updates({ port: fake.port, schedule: clock.schedule });
		expect(await controller.start()).toEqual({ state: "up-to-date", version: "0.6.2" });
		expect(fake.calls.checks).toBe(1);
		expect(clock.calls.map((call) => call.ms)).toEqual([UPDATE_CHECK_MS]);
		clock.calls[0]?.tick();
		await flushed();
		expect(fake.calls.checks).toBe(2);
		controller.stop();
		expect(clock.stopped).toBe(true);
	});

	test("a newer version downloads in the background and waits", async () => {
		const fake = fakePort({ check: async () => AVAILABLE });
		const states: UpdateState[] = [];
		const controller = new Updates({ port: fake.port, onChange: (state) => states.push(state) });
		expect(await controller.start()).toEqual({ state: "ready", version: "0.6.2", next: "0.6.3" });
		expect(fake.calls.downloads).toBe(1);
		expect(fake.calls.applies).toBe(0);
		expect(ready(states)).toEqual([{ state: "ready", version: "0.6.2", next: "0.6.3" }]);
	});

	test("a later check that finds nothing newer leaves the prepared update ready", async () => {
		let found = READY;
		const fake = fakePort({ check: async () => found });
		const states: UpdateState[] = [];
		const controller = new Updates({ port: fake.port, onChange: (state) => states.push(state) });
		expect(await controller.start()).toEqual({ state: "ready", version: "0.6.2", next: "0.6.3" });
		found = NONE;
		expect(await controller.check()).toEqual({ state: "ready", version: "0.6.2", next: "0.6.3" });
		expect(ready(states)).toEqual([{ state: "ready", version: "0.6.2", next: "0.6.3" }]);
	});

	test("the same version is up to date and is not downloaded", async () => {
		const fake = fakePort({
			check: async () => ({ ...AVAILABLE, version: "0.6.2" }),
		});
		const controller = new Updates({ port: fake.port });
		expect(await controller.start()).toEqual({ state: "up-to-date", version: "0.6.2" });
		expect(fake.calls.downloads).toBe(0);
	});

	test("an older version is up to date and is not downloaded", async () => {
		const fake = fakePort({
			check: async () => ({ ...AVAILABLE, version: "0.6.0" }),
		});
		const controller = new Updates({ port: fake.port });
		expect(await controller.start()).toEqual({ state: "up-to-date", version: "0.6.2" });
		expect(fake.calls.downloads).toBe(0);
	});

	test("a failed check is only logged", async () => {
		const fake = fakePort({
			check: async () => {
				throw new Error("offline");
			},
		});
		const log: string[] = [];
		const states: UpdateState[] = [];
		const controller = new Updates({
			port: fake.port,
			log: (line) => log.push(line),
			onChange: (state) => states.push(state),
		});
		expect(await controller.start()).toEqual({ state: "idle", version: "0.6.2" });
		expect(ready(states)).toEqual([]);
		expect(states.some((state) => state.state === "up-to-date")).toBe(false);
		expect(log).toContain("update: check failed: offline");
	});

	test("a failed download is only logged", async () => {
		const fake = fakePort({
			check: async () => AVAILABLE,
			download: async () => {
				throw new Error("no room");
			},
		});
		const log: string[] = [];
		const states: UpdateState[] = [];
		const controller = new Updates({
			port: fake.port,
			log: (line) => log.push(line),
			onChange: (state) => states.push(state),
		});
		expect(await controller.start()).toEqual({ state: "idle", version: "0.6.2" });
		expect(ready(states)).toEqual([]);
		expect(log).toContain("update: download failed: no room");
	});

	test("only Restart applies a prepared update, and never at start", async () => {
		const fake = fakePort({ check: async () => READY });
		const controller = new Updates({ port: fake.port });
		expect((await controller.start()).state).toBe("ready");
		expect(fake.calls.applies).toBe(0);
		await controller.restart();
		expect(fake.calls.applies).toBe(1);
	});

	test("Restart does nothing without a prepared update", async () => {
		const fake = fakePort({});
		const controller = new Updates({ port: fake.port });
		await controller.start();
		await controller.restart();
		expect(fake.calls.applies).toBe(0);
	});

	test("a dev build never checks, even when asked", async () => {
		const fake = fakePort({ channel: "dev", check: async () => AVAILABLE });
		const clock = fakeSchedule();
		const controller = new Updates({ port: fake.port, schedule: clock.schedule });
		expect(await controller.start()).toEqual({ state: "idle", version: "0.6.2", dev: true });
		expect(await controller.check()).toEqual({ state: "idle", version: "0.6.2", dev: true });
		expect(fake.calls.checks).toBe(0);
		expect(clock.calls).toEqual([]);
	});
});
