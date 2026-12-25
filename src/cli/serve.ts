/**
 * The server process: opens the store, starts the agents, the tasks runner and
 * the HTTP resources and MCP endpoint, and holds the home's lock so only one serve runs per home.
 */

import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { agentProgramFound, agentSettingsFor, createAgentStatusService, createModelCatalog, defaultAgentNames, defaultAgentUse, nextDefaultAgent, readAgentUsage, watchAgentUsage, readAgentsSettings, type AgentStatusService, type ModelCatalog } from "../agents/index.ts";
import { allMcpSecretValues, changeBotInHome, onMcpSecretsWritten, openBotSearch, openBots, OwnSearch, readHomeBots, type Bots } from "../bots/index.ts";
import {
  checkListenAddresses,
  clearBotCredentials,
  issueBotTools,
  openBotFeeds,
  openBotDreaming,
  openBotReviews,
  openDesktopPublisher,
  openBotFileGuard,
  type BotFileGuard,
  openBotMcp,
  openProposalQuestions,
  openProjectQuestions,
  openSettingsQuestions,
  openTriggerQuestions,
  readListenSettings,
  readTailnetSettings,
  realProbe,
  revokeBotTokens,
  loadServerKey,
  sourceCommit,
  SOURCE_ROOT,
  startMcpServer,
  startNodeLink,
  startTailnet,
  startTelegram,
  commandAnswers,
  Terminals,
  type BotApi,
  type Interfaces,
  type McpListenerStarter,
  type RetryPolicy,
  type RunningTailnet,
  type RunningTelegram,
  type ServerVersion,
  type TailnetControl,
  type TailscaleBinding,
  type TopicSync,
} from "../connection/index.ts";
import { systemClock, type Clock } from "../platform/process-group.ts";
import { writeJsonAtomicSync } from "../platform/atomic-write.ts";
import { withLockFile, LockTimeoutError } from "../platform/file-lock.ts";
import { saidVersion } from "../platform/packaged.ts";
import { messageOf, repeatEvery } from "../platform/support.ts";
import type { FileWatchOptions } from "../platform/watch.ts";
import { ensureProjectBriefs } from "../projects/brief.ts";
import { openStore, reclaimStoreSpace } from "../store/index.ts";
import { openRunner, type Runner } from "../tasks/runner.ts";
import { SecretMask, type Chats } from "../chats/index.ts";
import type { Tasks } from "../tasks/types.ts";
import { makeHomeAdapters } from "./adapters.ts";
import { readHomeProjects } from "./home-projects.ts";
import { earlierHomeRefusal, lockPath, readRunFile, runFilePath, storePath, type RunFile } from "./home.ts";
export { readRunFile, type RunFile } from "./home.ts";
import { realServiceHost, serviceSpecFor, type ServiceHost, type ServiceSpec } from "./service.ts";
import { EARLIER_SERVICE_LABEL } from "./earlier-names.ts";
import { noteStartStep, startTotalLine, timeStartStep } from "./start-time.ts";
import { repeatWithClock } from "../platform/watch.ts";

/** How often the runner is asked to open due repeat runs. */
const TICK_MS = 60_000;

export interface ServeOptions {
  readonly home: string;
  readonly port: number;
  readonly log?: ((message: string) => void) | undefined;
  /** The clock of settings and tasks; a clock with timers also drives the repeat tick. */
  readonly clock?: (() => number) | Clock | undefined;
  /** Test injection: what the agents say of their models; production asks the agents' own programs in the background. */
  readonly models?: ModelCatalog | undefined;
  /** Asks each installed agent of the settings for its models once the server has started; the `operad` program does. */
  readonly askModels?: boolean | undefined;
  // Test injection: the agents' installed and login states; production asks their own programs.
  readonly agentStatus?: AgentStatusService | undefined;
  /** Test injection: the interfaces the listen addresses are checked against; production asks the machine. */
  readonly interfaces?: Interfaces | undefined;
  /** Test injection: starts the server's listeners; production uses Bun.serve. */
  readonly listen?: McpListenerStarter | undefined;
  /** Test injection for Telegram; production reads the home's token and uses the real API. */
  readonly telegram?:
    | {
        readonly api?: BotApi | undefined;
        readonly clock?: (() => number) | undefined;
        readonly wait?: ((ms: number, signal: AbortSignal) => Promise<void>) | undefined;
        readonly retry?: RetryPolicy | undefined;
      }
    | undefined;
  /** Test injection: the version worker nodes are given; production uses this source folder's commit. */
  readonly nodeVersion?: ServerVersion | undefined;
  /** Test injection: the service the doctor reads, its host and the PATH agent checks use. */
  readonly serviceSpec?: ServiceSpec | undefined;
  readonly serviceHost?: ServiceHost | undefined;
  readonly doctorPath?: string | undefined;
  /** Test injection: when the server started and which version it runs, for the doctor. */
  readonly startedAt?: number | undefined;
  readonly version?: string | undefined;
  /** Test injection for the tailnet node; production uses the real binding. */
  readonly tailnet?: {
    readonly binding?: TailscaleBinding | undefined;
    readonly clock?: (() => number) | undefined;
    readonly machine?: string | undefined;
    readonly readAuthKey?: (() => Promise<string | undefined>) | undefined;
    readonly watchOptions?: FileWatchOptions | undefined;
    readonly platform?: NodeJS.Platform | undefined;
    readonly library?: (() => string | undefined) | undefined;
    readonly tailnetLibrary?: (() => string | undefined) | undefined;
  } | undefined;
}

export interface RunningServe {
  readonly url: string;
  readonly port: number;
  /** The origin on each address the server listens on, 127.0.0.1 first. */
  readonly origins: readonly string[];
  readonly runner: Runner;
  readonly tasks: Tasks;
  readonly chats: Chats;
  readonly bots: Bots;
  readonly telegram: RunningTelegram;
  /** Opens due repeat runs and starts what can start now. */
  tick(): void;
  /** Stops the sessions, the endpoint and the store, and gives the lock back. */
  stop(): Promise<void>;
}

/** The file a stopping serve leaves while it finishes its running work. */
export const SERVE_STOPPING_FILE = "serve-stopping.json";

export function serveStoppingPath(home: string): string {
  return join(home, SERVE_STOPPING_FILE);
}

/** The pid of the serve that is stopping, when the marker is readable. */
export function readServeStopping(home: string): number | undefined {
  try {
    const value: unknown = JSON.parse(readFileSync(serveStoppingPath(home), "utf8"));
    if (typeof value !== "object" || value === null) return undefined;
    const pid = (value as Record<string, unknown>).pid;
    return typeof pid === "number" && Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

export function writeServeStopping(home: string, pid: number): void {
  writeJsonAtomicSync(serveStoppingPath(home), { pid });
}

/** Removes the marker; with a pid, only when it still names that process. */
export function clearServeStopping(home: string, pid?: number): void {
  if (pid !== undefined && readServeStopping(home) !== pid) return;
  rmSync(serveStoppingPath(home), { force: true });
}

export class ServeAlreadyRunning extends Error {
  constructor(home: string, message = `a server already runs on ${home}`) {
    super(message);
    this.name = "ServeAlreadyRunning";
  }
}

export class ServeStopping extends ServeAlreadyRunning {
  constructor(home: string) {
    super(home, `a server is still stopping on ${home}`);
    this.name = "ServeStopping";
  }
}

function holderPid(error: LockTimeoutError): number | undefined {
  const match = /^pid (\d+)$/.exec(error.holder);
  return match === null ? undefined : Number(match[1]);
}

function clockFunction(clock: ServeOptions["clock"]): (() => number) | undefined {
  if (typeof clock === "function") return clock;
  if (clock === undefined) return undefined;
  const now = Reflect.get(clock, "now");
  return typeof now === "function" ? () => Number(now.call(clock)) : undefined;
}

function tickTimer(clock: ServeOptions["clock"], callback: () => void): () => void {
  const timers =
    clock !== undefined && typeof clock === "object" && clock !== null
      ? (clock as Partial<Clock>)
      : undefined;
  if (
    timers === undefined ||
    typeof timers.setTimeout !== "function" ||
    typeof timers.clearTimeout !== "function"
  ) {
    return repeatEvery(TICK_MS, callback);
  }
  return repeatWithClock(timers as Clock, TICK_MS, callback);
}

function requireTailnet(running: RunningTailnet | undefined): RunningTailnet {
  if (running === undefined) throw new Error("the tailnet node is not running");
  return running;
}

/** Starts the server on a home. Rejects when another serve holds the home. */
export async function startServe(options: ServeOptions): Promise<RunningServe> {
  const { home } = options;
  const refusal = earlierHomeRefusal(home);
  if (refusal !== undefined) throw new Error(refusal);
  // The one set of secret values: every text that enters the store, a stream or the log is masked with it.
  const mask = new SecretMask({ present: () => allMcpSecretValues(home) });
  const stopMaskRefresh = onMcpSecretsWritten((written) => {
    if (written === home) mask.refresh();
  });
  const written = options.log ?? ((message: string) => void process.stderr.write(`${message}\n`));
  const log = (message: string): void => written(mask.text(message));
  const now = clockFunction(options.clock) ?? Date.now;
  const begun = now();
  let reported = false;
  const reportTotal = (): void => {
    if (reported) return;
    reported = true;
    log(startTotalLine(now() - begun));
  };
  const time = <T>(name: string, run: () => T): T => timeStartStep(now, log, name, run);
  const lockStarted = now();
  mkdirSync(home, { recursive: true });

  const held = Promise.withResolvers<void>();
  const acquired = Promise.withResolvers<void>();
  const lockRun = withLockFile(
    lockPath(home),
    () => {
      // Taking the lock again means no earlier serve is stopping; drop a
      // marker a crashed stop may have left behind.
      clearServeStopping(home);
      acquired.resolve();
      return held.promise;
    },
    { timeoutMs: 0, label: "serve", onLog: log },
  );
  lockRun.catch((error: unknown) => {
    if (!(error instanceof LockTimeoutError)) {
      acquired.reject(error);
      return;
    }
    const stopping = readServeStopping(home);
    const holder = holderPid(error);
    acquired.reject(
      stopping !== undefined && (holder === undefined || holder === stopping)
        ? new ServeStopping(home)
        : new ServeAlreadyRunning(home),
    );
  });
  try {
    await acquired.promise;
  } catch (error) {
    noteStartStep(log, "server start", now() - lockStarted);
    reportTotal();
    throw error;
  }
  noteStartStep(log, "server start", now() - lockStarted);

  const undo: (() => void | Promise<void>)[] = [stopMaskRefresh];
  const unwind = async (): Promise<void> => {
    for (const step of undo.splice(0).reverse()) {
      try {
        await step();
      } catch (error) {
        log(`stopping: ${messageOf(error)}`);
      }
    }
    // The run file stays while the server stops, so a start beside it is
    // told that a server is still stopping rather than that none runs.
    rmSync(runFilePath(home), { force: true });
    held.resolve();
    await lockRun;
  };

  try {
    const read = await time("settings", async () => {
      const agents = await readAgentsSettings(home);
      if (!agents.ok) throw new Error(agents.message);
      const projects = await readHomeProjects(home);
      if (!projects.ok) throw new Error(projects.message);
      const homeBots = await readHomeBots(home);
      if (!homeBots.ok) throw new Error(homeBots.message);
      const tailnetSettings = await readTailnetSettings(home, options.tailnet?.machine);
      if (!tailnetSettings.ok) throw new Error(tailnetSettings.message);
      const listenSettings = await readListenSettings(home);
      if (!listenSettings.ok) throw new Error(listenSettings.message);
      const listening = checkListenAddresses(listenSettings.addresses, options.interfaces);
      if (!listening.ok) throw new Error(listening.message);
      return { agents, projects, homeBots, tailnetSettings, listening };
    });
    const { agents, projects, homeBots, tailnetSettings, listening } = read;

    const ensureBriefs = (paths: readonly string[]): void => {
      for (const path of paths) {
        try {
          ensureProjectBriefs(path, log);
        } catch (error) {
          log(`writing the brief in ${path} failed: ${messageOf(error)}`);
        }
      }
    };
    time("project briefs", () => {
      ensureBriefs(projects.projects.map((project) => project.path));
    });

    // Before this server has the store open and before it answers: it holds the thread.
    time("free space", () => reclaimStoreSpace({ path: storePath(home), log }));
    const store = time("chats and tasks", () => openStore({ path: storePath(home) }));
    undo.push(() => store.close());
    const bots = time("bots", () => {
      const opened = openBots({
        store,
        home,
        ...(clockFunction(options.clock) === undefined ? {} : { clock: clockFunction(options.clock) }),
      });
      for (const bot of homeBots.bots) opened.apply(bot);
      return opened;
    });
    const adaptersFor = (names: readonly string[], settings: typeof agents.settings) =>
      makeHomeAdapters(names, settings, home);
    const adapters = time("agent settings", () =>
      adaptersFor(defaultAgentNames(agents.settings), agents.settings),
    );
    // A token of a bot's session that an earlier server left behind ends here, with its file.
    const botCredentials = join(home, "bot-credentials");
    revokeBotTokens(store);
    clearBotCredentials(botCredentials);
    /** The server's address, known once it listens; a bot's session asks for it. */
    let mcpUrl: string | undefined;
    // Worker nodes dial in here; the checks of a queue that names one run over its connection.
    const commit = sourceCommit();
    // The check after a round is made once the chats are open; until then it has accepted nothing.
    let guard: BotFileGuard | undefined;
    const nodeLink = startNodeLink({
      store,
      key: loadServerKey(home),
      version: options.nodeVersion ?? (commit === undefined ? undefined : { commit, root: SOURCE_ROOT }),
      clock: systemClock,
      now: Date.now,
      log,
    });
    undo.push(() => nodeLink.stop());
    // The settings as last read, once the runner watches them.
    let homeAgentsNow = (): typeof agents.settings => agents.settings;
    const agentStatus = options.agentStatus ?? createAgentStatusService({
      home,
      clock: systemClock,
      modelOf: (agent) => agentSettingsFor(homeAgentsNow(), agent).model,
    });
    undo.push(() => agentStatus.close());
    const agentState = (agent: string) => agentStatus.read(agent, agentSettingsFor(homeAgentsNow(), agent).model).state;
    // An agent there only by default is asked for nothing while it is not installed or not logged in.
    const useOf = (agent: string) => defaultAgentUse(homeAgentsNow(), agent, agentState);
    const defaultAgent = () => nextDefaultAgent(useOf, (agent) => agentProgramFound(agent, home));
    const runner = time("tasks, chats and bots", () =>
      openRunner({
        mask,
        botTools: (bot, chat) => issueBotTools({ store, url: () => mcpUrl, directory: botCredentials, ...(clockFunction(options.clock) === undefined ? {} : { clock: clockFunction(options.clock) }) }, bot, chat),
        store,
        adapters,
        installed: (agent: string) => agentProgramFound(agent, home),
        agentState,
        adaptersFor,
        agents: agents.settings,
        projects: projects.projects,
        bots,
        home,
        attachmentsDir: join(home, "attachments"),
        ...(options.clock === undefined ? {} : { clock: options.clock }),
        log,
        memoryRepaired: (bot, paths) => guard?.acceptFiles(bot, paths),
        timeStep: time,
        nodes: nodeLink.host,
      }),
    );
    undo.push(() => runner.stop());
    homeAgentsNow = () => runner.currentAgentsSettings();
    // A task that waited for an agent's login starts when its state is told; after the read that told it has returned.
    undo.push(
      agentStatus.watch(() => {
        if (homeAgentsNow().noFile === true) queueMicrotask(() => runner.tick());
      }),
    );
    const search = time("bots' search", () => openBotSearch(store, home));
    undo.push(() => search.close());
    const fileGuard = openBotFileGuard({ store, home, chats: runner.chats, log });
    guard = fileGuard;
    undo.push(() => fileGuard.close());
    const catalog = options.models ?? createModelCatalog({ log, clock: systemClock, home });
    undo.push(() => catalog.close?.());
    const modelCatalog: ModelCatalog = {
      read: (agent) => {
        const use = useOf(agent);
        if (use === "use") return catalog.read(agent);
        return { kind: use === "wait" ? "waiting" : "none" };
      },
      watch: (listener) => catalog.watch?.(listener) ?? (() => undefined),
    };
    await time("questions about the list", () =>
      openProjectQuestions({
        store,
        chats: runner.chats,
        served: () => runner.served,
        home,
        agentNames: defaultAgentNames(agents.settings),
        models: modelCatalog,
        log,
      }).recover(),
    );
    await time("settings changes", () =>
      openSettingsQuestions({ store, chats: runner.chats, served: () => runner.served, log }).recover(),
    );
    await time("bots' proposals", () =>
      openProposalQuestions({ store, chats: runner.chats, log, home, applied: (bot, proposal) => fileGuard.accept(bot, proposal), repaired: (bot, paths) => fileGuard.acceptFiles(bot, paths) }).recover(),
    );
    // The servers of other makers a bot's chat is given; a person's own settings call adds one a bot proposed.
    const botMcp = openBotMcp({
      store,
      mask,
      chats: runner.chats,
      home,
      log,
      probe: realProbe(),
      addServer: async (botId, server) => {
        await changeBotInHome(
          { home, bots, agentNames: defaultAgentNames(agents.settings), effects: runner.botEffects },
          botId,
          { addMcpServers: [server] },
        );
      },
    });
    runner.setMcpSource((chatId, agent) => botMcp.forChat(chatId, agent));
    await time("bots' tool servers", () => botMcp.recover());
    // A bot's reviews: the person starts one; a bot with automatic review starts its own on the tick.
    let dreaming: ReturnType<typeof openBotDreaming> | undefined;
    const reviews = openBotReviews({
      store,
      chats: runner.chats,
      home,
      bots: () => bots.list(),
      log,
      memoryWritten: (bot, paths) => fileGuard.acceptFiles(bot, paths),
      dreaming: (bot) => dreaming?.running(bot),
      ...(clockFunction(options.clock) === undefined ? {} : { clock: clockFunction(options.clock) }),
    });
    // Dreaming: the person starts it, or a bot with the switch on has it due once a night.
    dreaming = openBotDreaming({
      store,
      chats: runner.chats,
      home,
      bots: () => bots.list(),
      log,
      reviewing: (bot) => reviews.running(bot),
      memoryWritten: (bot, paths) => fileGuard.acceptFiles(bot, paths),
      ...(clockFunction(options.clock) === undefined ? {} : { clock: clockFunction(options.clock) }),
    });
    undo.push(() => dreaming.stop());
    undo.push(() => reviews.stop());
    // A trigger's command runs only after the person said yes to it, so the question comes first.
    const triggers = openTriggerQuestions({
      store,
      chats: runner.chats,
      served: () => runner.served,
      bots: () => bots.list(),
      home,
      log,
      approved: () => runner.tick(),
    });
    await time("triggers", () => triggers.check());
    undo.push(
      time("repeating tasks", () =>
        tickTimer(options.clock, () => {
          void triggers.check();
          runner.tick();
          // The reviews first: Dreaming waits for one that starts now.
          void reviews.check().finally(() => dreaming.check());
        }),
      ),
    );
    const terminals = time(
      "terminals",
      () =>
        new Terminals({
          projectFolder: (id) => runner.served.find((project) => project.id === id)?.projects.projectPath,
          log,
        }),
    );
    undo.push(() => terminals.stop());
    const liveAgents = {
      get agents() {
        return runner.currentAgentsSettings().agents;
      },
    };
    // What is left of each plan, for the routes and for /queues and /usage in Telegram: only the agents in use are asked.
    const readUsage = (wait = false) =>
      readAgentUsage({
        wait,
        settings: runner.currentAgentsSettings(),
        agents: defaultAgentNames(runner.currentAgentsSettings()).filter((agent) => useOf(agent) === "use"),
        home,
        projects: runner.served.map((served) => served.projects),
      });
    let runningTailnet: RunningTailnet | undefined;
    const tailnetControl: TailnetControl = {
      status: async () => await requireTailnet(runningTailnet).status(),
      setEnabled: async (enabled) => await requireTailnet(runningTailnet).setEnabled(enabled),
      logOut: async () => await requireTailnet(runningTailnet).logOut(),
    };
    // Telegram starts after the server listens: a topic made before that is the app's only.
    let runningTelegram: RunningTelegram | undefined;
    const topicSync: TopicSync = {
      create: async (botId, name) => await runningTelegram?.topics?.create(botId, name),
      rename: async (chatId, name) => await runningTelegram?.topics?.rename(chatId, name),
    };
    const mcp = time("listen", () =>
      startMcpServer({
        nodeLink,
        store,
        chats: runner.chats,
        projects: runner.served,
        port: options.port,
        ownSearch: new OwnSearch(search, store),
        mask,
        memoryWritten: (bot, paths) => fileGuard.acceptFiles(bot, paths),
        alsoListenOn: listening.addresses.slice(1),
        ...(options.listen === undefined ? {} : { listen: options.listen }),
        log,
        startedAt: options.startedAt ?? begun,
        version: options.version ?? commit,
        service:
          options.serviceSpec ??
          serviceSpecFor({ home, port: options.port }, process.env, process.platform, EARLIER_SERVICE_LABEL),
        serviceHost: options.serviceHost ?? realServiceHost(),
        doctorPath: options.doctorPath ?? process.env.PATH,
        resources: {
          tasks: runner.tasks,
          bots,
          home,
          botEffects: runner.botEffects,
          memoryWritten: (bot: string, paths: readonly string[]) => fileGuard.acceptFiles(bot, paths),
          reviews,
          dreaming,
          agents: liveAgents,
          agentNames: defaultAgentNames(agents.settings),
          installed: (agent: string) => agentProgramFound(agent, home),
          models: modelCatalog,
          agentStatus,
          defaultAgent,
          readUsage: () => readUsage(),
          watchUsage: watchAgentUsage,
          terminals,
          tailnet: tailnetControl,
          version: saidVersion(SOURCE_ROOT, commit),
          workerNodes: () => nodeLink.nodes(),
          watchQueues: (listener) => nodeLink.watch(listener),
          topics: topicSync,
        },
      }),
    );
    undo.push(() => mcp.stop());
    mcpUrl = mcp.url;
    const botFeeds = openBotFeeds({ store, chats: runner.chats, served: runner.served, tasks: runner.tasks, log });
    undo.push(() => botFeeds.close());
    // The desktop app's updates: published after merges into the project desktop-updates.json names, served above.
    const desktopPublisher = openDesktopPublisher({
      home,
      store,
      projects: () =>
        runner.served.map((served) => ({
          id: served.id,
          projectPath: served.projects.projectPath,
          mainBranch: served.projects.settings().mainBranch,
        })),
      log,
    });
    undo.push(() => desktopPublisher.close());
    // A merge while the server was stopped is published at the start.
    desktopPublisher.request();
    const telegram = await time("Telegram", () =>
      startTelegram({
        home,
        store,
        chats: runner.chats,
        tasks: runner.tasks,
        log,
        answerCommand: commandAnswers({
          queues: () => ({
            served: runner.served,
            store,
            agentNames: defaultAgentNames(agents.settings),
            workerNodes: () => nodeLink.nodes(),
          }),
          today: () => ({ served: runner.served, store, chats: runner.chats, tasks: runner.tasks, bots, models: modelCatalog }),
          doctor: () => mcp.doctor(),
          usage: readUsage,
          now: clockFunction(options.clock) ?? Date.now,
        }),
        ...(options.telegram?.api === undefined ? {} : { api: options.telegram.api }),
        ...(options.telegram?.clock !== undefined
          ? { clock: options.telegram.clock }
          : clockFunction(options.clock) !== undefined
            ? { clock: clockFunction(options.clock) }
            : {}),
        ...(options.telegram?.wait === undefined ? {} : { wait: options.telegram.wait }),
        ...(options.telegram?.retry === undefined ? {} : { retry: options.telegram.retry }),
      }),
    );
    runningTelegram = telegram;
    undo.push(() => telegram.stop());
    const port = Number(new URL(mcp.url).port);
    const injected = options.tailnet;
    const tailnet = await time("network", () =>
      startTailnet({
        home,
        store,
        settings: tailnetSettings.settings,
        logger: {
          write: async (text) => {
            log(text.trimEnd());
            return text;
          },
        },
        target: async () => ({ target: { host: "127.0.0.1", port } }),
        ...(injected?.binding === undefined ? {} : { binding: injected.binding }),
        ...(injected?.clock === undefined ? {} : { clock: injected.clock }),
        ...(injected?.machine === undefined ? {} : { machine: injected.machine }),
        ...(injected?.readAuthKey === undefined ? {} : { readAuthKey: injected.readAuthKey }),
        ...(injected?.watchOptions === undefined ? {} : { watchOptions: injected.watchOptions }),
        ...(injected?.platform === undefined ? {} : { platform: injected.platform }),
        ...(injected?.library === undefined ? {} : { library: injected.library }),
        ...(injected?.tailnetLibrary === undefined ? {} : { tailnetLibrary: injected.tailnetLibrary }),
      }),
    );
    runningTailnet = tailnet;
    undo.push(() => tailnet.stop());
    time("server address", () => {
      const run: RunFile = {
        pid: process.pid,
        port,
        url: mcp.url,
        startedAt: begun,
        ...(commit === undefined ? {} : { version: commit }),
      };
      writeJsonAtomicSync(runFilePath(home), run);
    });

    const cleanupClock = typeof options.clock === "object" ? options.clock : undefined;
    const cleanup = (): void => {
      void runner.sweepEnded().catch((error: unknown) => log(`cleanup failed: ${messageOf(error)}`));
    };
    if (cleanupClock === undefined) {
      const timer = setTimeout(cleanup, 0);
      undo.push(() => clearTimeout(timer));
    } else {
      const timer = cleanupClock.setTimeout(cleanup, 0);
      undo.push(() => cleanupClock.clearTimeout(timer));
    }
    let stopping: Promise<void> | undefined;
    const running: RunningServe = {
      url: mcp.url,
      port,
      origins: mcp.origins,
      runner,
      tasks: runner.tasks,
      chats: runner.chats,
      bots,
      telegram,
      tick: () => runner.tick(),
      stop: () =>
        (stopping ??= (async () => {
          writeServeStopping(home, process.pid);
          try {
            await unwind();
          } finally {
            clearServeStopping(home, process.pid);
          }
        })()),
    };
    if (options.askModels === true) {
      // Behind the start: nothing waits for it, and a form opened later finds the lists there or is told.
      const ask = (): void => {
        for (const agent of defaultAgentNames(homeAgentsNow())) modelCatalog.read(agent);
      };
      const timer = setTimeout(ask, 0);
      undo.push(() => clearTimeout(timer));
      // With no agents.json an agent is asked only once its login is told, which may be after that.
      undo.push(
        agentStatus.watch(() => {
          if (homeAgentsNow().noFile === true) queueMicrotask(ask);
        }),
      );
    }
    reportTotal();
    return running;
  } catch (error) {
    reportTotal();
    await unwind();
    throw error;
  }
}
