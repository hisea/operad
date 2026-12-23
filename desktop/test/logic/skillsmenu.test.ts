import { expect, test } from "bun:test";
import type { AgentOption } from "../../src/api/operad-api";
import { agentTakesTools, filterSkills, namesTools, serverStateWord } from "../../src/logic/skillsmenu";

const skills = [{ name: "review", description: "Propose what to Remember." }, { name: "weread" }];

test("the search of the skills menu reads a skill's name and description, without regard to case", () => {
  expect(filterSkills(skills, "  ").map((skill) => skill.name)).toEqual(["review", "weread"]);
  expect(filterSkills(skills, "WERE").map((skill) => skill.name)).toEqual(["weread"]);
  expect(filterSkills(skills, "remember").map((skill) => skill.name)).toEqual(["review"]);
  expect(filterSkills(skills, "zz")).toEqual([]);
});

test("each state of a tool server has its own words", () => {
  expect([serverStateWord("on"), serverStateWord("off"), serverStateWord("waiting")]).toEqual(["On", "Off", "Waiting for you"]);
});

test("an empty list leaves the question to the agent: whether it takes skills", () => {
  const agent = (name: string, takes: boolean): AgentOption => ({ name, access: [], efforts: [], skills: takes, models: [], typed: false });
  const agents = [agent("claude", true), agent("radian", false)];
  expect(agentTakesTools(agents, "claude")).toBe(true);
  expect(agentTakesTools(agents, "radian")).toBe(false);
  expect(agentTakesTools(agents, undefined)).toBe(false);
  expect(namesTools({ skills: [], toolServers: [] })).toBe(false);
  expect(namesTools({ skills: [], toolServers: [{ name: "wiki", state: "off" }] })).toBe(true);
});
