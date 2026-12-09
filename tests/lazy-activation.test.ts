import { describe, expect, test } from "bun:test";

import claudeCompat from "../index.ts";

const CLAUDE_TOOLS = ["Skill", "AskUserQuestion", "Agent", "TodoWrite"];
const SKILL_PATH = "/skills/grilling/SKILL.md";

type Handler = (event: unknown, ctx: unknown) => unknown;

function fakePi() {
  let active = ["read", "bash"];
  const handlers = new Map<string, Handler[]>();
  const pi = {
    registerTool(tool: { name: string; defaultActive?: boolean }) {
      if (tool.defaultActive !== false) active.push(tool.name);
    },
    registerCommand() {},
    getActiveTools: () => [...active],
    setActiveTools(names: string[]) {
      active = names;
    },
    getCommands: () => [
      {
        name: "skill:grilling",
        source: "skill",
        sourceInfo: { path: SKILL_PATH },
      },
      {
        name: "skill:how",
        source: "skill",
        sourceInfo: { path: "/skills/how/SKILL.md" },
      },
    ],
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
  };
  claudeCompat(pi as never);
  return {
    active: () => active,
    emit: async (name: string, event: unknown = {}) => {
      for (const handler of handlers.get(name) ?? [])
        await handler(event, {
          cwd: "/work",
          sessionManager: { getBranch: () => [], getSessionId: () => "s" },
        });
    },
    resetTools: (names: string[]) => {
      active = names;
    },
  };
}

const hasClaudeTools = (active: string[]) =>
  CLAUDE_TOOLS.every((tool) => active.includes(tool));

describe("lazy tool activation", () => {
  test("a fresh session has none of the four tools active", () => {
    expect(fakePi().active()).toEqual(["read", "bash"]);
  });

  test("/skill:name activates them", async () => {
    const pi = fakePi();
    await pi.emit("input", {
      text: "/skill:grilling plan",
      source: "interactive",
    });
    expect(hasClaudeTools(pi.active())).toBe(true);
    expect(pi.active()).toContain("read");
  });

  test("an unknown /skill: name does not", async () => {
    const pi = fakePi();
    await pi.emit("input", { text: "/skill:nope", source: "interactive" });
    expect(pi.active()).toEqual(["read", "bash"]);
  });

  test("a Claude-style alias such as /how activates them", async () => {
    const pi = fakePi();
    await pi.emit("input", { text: "/how it works", source: "interactive" });
    expect(hasClaudeTools(pi.active())).toBe(true);
  });

  test("reading a skill's SKILL.md activates them", async () => {
    const pi = fakePi();
    await pi.emit("tool_call", {
      toolName: "read",
      input: { path: "/skills/grilling/SKILL.md" },
    });
    expect(hasClaudeTools(pi.active())).toBe(true);
  });

  test("reading another file does not", async () => {
    const pi = fakePi();
    await pi.emit("tool_call", {
      toolName: "read",
      input: { path: "/work/README.md" },
    });
    expect(pi.active()).toEqual(["read", "bash"]);
  });

  test("leading whitespace is not a skill command", async () => {
    const pi = fakePi();
    await pi.emit("input", { text: " /skill:grilling", source: "interactive" });
    expect(pi.active()).toEqual(["read", "bash"]);
  });

  test("a skill command sent by an extension activates them", async () => {
    const pi = fakePi();
    await pi.emit("input", { text: "/skill:grilling", source: "extension" });
    expect(hasClaudeTools(pi.active())).toBe(true);
  });

  test("a read through an @ prefix of a skill file activates them", async () => {
    const pi = fakePi();
    await pi.emit("tool_call", {
      toolName: "read",
      input: { path: "@/skills/grilling/SKILL.md" },
    });
    expect(hasClaudeTools(pi.active())).toBe(true);
  });

  test("a resumed session keeps protecting already-active tools", async () => {
    const pi = fakePi();
    pi.resetTools(["read", "bash", ...CLAUDE_TOOLS]);
    await pi.emit("session_start");
    pi.resetTools(["read", "bash"]);
    await pi.emit("session_tree");
    expect(hasClaudeTools(pi.active())).toBe(true);
  });

  test("activation survives a tree jump and a compaction", async () => {
    const pi = fakePi();
    await pi.emit("input", { text: "/skill:grilling", source: "interactive" });
    pi.resetTools(["read", "bash"]);
    await pi.emit("session_tree");
    expect(hasClaudeTools(pi.active())).toBe(true);
    pi.resetTools(["read", "bash"]);
    await pi.emit("session_compact");
    expect(hasClaudeTools(pi.active())).toBe(true);
  });

  test("tree and compact events do nothing before a trigger", async () => {
    const pi = fakePi();
    await pi.emit("session_tree");
    await pi.emit("session_compact");
    expect(pi.active()).toEqual(["read", "bash"]);
  });

  test("a repeated trigger leaves the tool set unchanged", async () => {
    const pi = fakePi();
    await pi.emit("input", { text: "/skill:grilling", source: "interactive" });
    const once = [...pi.active()];
    await pi.emit("input", { text: "/skill:grilling", source: "interactive" });
    await pi.emit("tool_call", {
      toolName: "read",
      input: { path: SKILL_PATH },
    });
    expect(pi.active()).toEqual(once);
  });
});
