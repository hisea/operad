// What the app learns of the server's sections of Settings: from the answers of its own reads, a server without a route
// among them, and nothing of the server before.
import { describe, expect, test } from "bun:test";
import { OperadApiError, type AgentSettingsList } from "../../src/api/operad-api";
import { SectionFacts } from "../../src/logic/sectionfacts";
import type { ServerSections } from "../../src/logic/settingspage";
import { AgentList } from "../../src/logic/setup";
import { TailnetNode } from "../../src/logic/tailnetpage";
import { WorkerNodes } from "../../src/logic/workernodes";

const UNTOLD: ServerSections = { tailnet: undefined, agents: undefined, nodes: undefined };
const never = <T>(): Promise<T> => Promise.reject(new Error("not asked"));
const failing = <T>(status: number): Promise<T> => Promise.reject(new OperadApiError(status, "no"));

describe("what the app knows of the server's sections", () => {
  test("is told section by section, and forgotten with the server, whose late answers count no more", () => {
    let known = UNTOLD;
    const facts = new SectionFacts((next) => {
      known = next;
    });
    const first = facts.learner();
    first("agents", true);
    first("nodes", false);
    expect(known).toEqual({ tailnet: undefined, agents: true, nodes: false });
    facts.forget();
    expect(known).toEqual(UNTOLD);
    first("tailnet", true);
    expect(known).toEqual(UNTOLD);
    facts.learner()("tailnet", false);
    expect(known).toEqual({ ...UNTOLD, tailnet: false });
  });

  test("a server without a route is said to be missing it; another failure says nothing", async () => {
    for (const [status, missing] of [[404, true], [500, false]] as const) {
      const agents = new AgentList({ readAgentSettings: () => failing(status), watchAgentStatus: never }, () => undefined);
      const nodes = new WorkerNodes({ listWorkerNodes: () => failing(status), removeWorkerNode: never }, () => undefined);
      const tailnet = new TailnetNode({ readTailnetSettings: () => failing(status), writeTailnetSettings: never, logOutTailnet: never }, () => undefined);
      let agentsMissing = false;
      let nodesMissing = false;
      agents.missing = () => {
        agentsMissing = true;
      };
      nodes.missing = () => {
        nodesMissing = true;
      };
      await Promise.all([agents.read(), nodes.read(), tailnet.read()]);
      expect([status, agentsMissing, nodesMissing, tailnet.missing()]).toEqual([status, missing, missing, missing]);
    }
  });

  test("a 404 that comes after a newer good read says nothing of the agents", async () => {
    const answers: { readonly give: (list: AgentSettingsList) => void; readonly fail: (error: Error) => void }[] = [];
    const agents = new AgentList(
      {
        readAgentSettings: () =>
          new Promise<AgentSettingsList>((give, fail) => {
            answers.push({ give, fail });
          }),
        watchAgentStatus: never,
      },
      () => undefined,
    );
    let missing = false;
    agents.missing = () => {
      missing = true;
    };
    const older = agents.read();
    const newer = agents.read();
    answers[1]?.give({ agents: [] });
    await newer;
    answers[0]?.fail(new OperadApiError(404, "no"));
    await older;
    expect(missing).toBe(false);
  });
});
