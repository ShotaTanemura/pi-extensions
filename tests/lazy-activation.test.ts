import { describe, expect, test } from "bun:test";

import claudeCompat from "../index.ts";

const CLAUDE_TOOLS = [
  "Skill",
  "AskUserQuestion",
  "Agent",
  "SendMessage",
  "TodoWrite",
  "WebSearch",
  "WebFetch",
];
const SKILL_PATH = "/skills/grilling/SKILL.md";

type Handler = (event: unknown, ctx: unknown) => unknown;

function fakePi() {
  let active = ["read", "bash"];
  const handlers = new Map<string, Handler[]>();
  const flags = new Map<string, boolean | string>();
  const registered: Array<{
    name: string;
    defaultActive?: boolean;
    annotations?: {
      readOnlyHint?: boolean;
      openWorldHint?: boolean;
    };
  }> = [];
  const builtins = ["read", "grep", "find", "ls", "bash", "edit", "write"];
  const pi = {
    registerTool(tool: {
      name: string;
      defaultActive?: boolean;
      annotations?: { readOnlyHint?: boolean; openWorldHint?: boolean };
    }) {
      registered.push(tool);
      if (tool.defaultActive !== false) active.push(tool.name);
    },
    registerCommand() {},
    registerShortcut() {},
    registerFlag(
      name: string,
      options: { type: "boolean" | "string"; default?: boolean | string },
    ) {
      if (!flags.has(name) && options.default !== undefined)
        flags.set(name, options.default);
    },
    getFlag: (name: string) => flags.get(name),
    appendEntry() {},
    getActiveTools: () => [...active],
    setActiveTools(names: string[]) {
      active = names;
    },
    getAllTools: () => [
      ...builtins.map((name) => ({
        name,
        sourceInfo: { source: "builtin" },
      })),
      ...registered.map((tool) => ({
        name: tool.name,
        annotations: tool.annotations,
        sourceInfo: { source: "extension" },
      })),
    ],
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
      let current = event;
      for (const handler of handlers.get(name) ?? []) {
        const result = await handler(current, {
          cwd: "/work",
          sessionManager: { getBranch: () => [], getSessionId: () => "s" },
          modelRegistry: { getAll: () => [], getAvailable: () => [] },
          mode: "tui",
          ui: { notify() {}, setStatus() {} },
        });
        const transformed = result as
          { action?: string; text?: string } | undefined;
        if (name === "input" && transformed?.action === "transform")
          current = { ...(current as object), text: transformed.text };
      }
    },
    resetTools: (names: string[]) => {
      active = names;
    },
  };
}

const hasClaudeTools = (active: string[]) =>
  CLAUDE_TOOLS.every((tool) => active.includes(tool));

describe("lazy tool activation", () => {
  test("a fresh session has none of the seven tools active", () => {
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

  test("a skill command sent by an extension does not", async () => {
    const pi = fakePi();
    await pi.emit("input", { text: "/skill:grilling", source: "extension" });
    expect(pi.active()).toEqual(["read", "bash"]);
  });

  test("a newline after the name is part of the name, as in pi", async () => {
    const pi = fakePi();
    await pi.emit("input", {
      text: "/skill:grilling\nplan",
      source: "interactive",
    });
    expect(pi.active()).toEqual(["read", "bash"]);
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
