import { describe, expect, test } from "bun:test";
import { tasksQuery, withAbout } from "../../src/logic/projecttasks";

describe("a project's list", () => {
  test("asks for the project's tasks alone, in the filter's states", () => {
    expect(tasksQuery({ project: "operad" }, "active")).toEqual({ project: "operad", state: ["pending", "working", "queued"] });
    expect(tasksQuery({ project: "operad" }, "done")).toEqual({ project: "operad", state: ["done"] });
    expect(tasksQuery({ bot: "lint" }, "closed")).toEqual({ bot: "lint", state: ["closed"] });
    expect(tasksQuery({}, "closed")).toEqual({ state: ["closed"] });
  });
});

describe("the text the ask button puts into the field", () => {
  const about = "About operad: ";
  test("is the field's whole text when it is empty", () => {
    expect(withAbout("", about)).toBe(about);
  });
  test("goes before a draft that is there", () => {
    expect(withAbout("the build is red", about)).toBe("About operad: the build is red");
  });
  test("goes there once", () => {
    expect(withAbout(withAbout("the build is red", about), about)).toBe("About operad: the build is red");
  });
});
