import { describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type ExtensionAPI,
  type ExtensionContext,
  initTheme,
  type ToolInfo,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import {
  EXIT_PLAN_MODE_TOOL,
  setBackgroundAgentCounter,
} from "../src/plan-mode-state.ts";
import { registerPlanMode } from "../src/plan-mode.ts";

type Handler = (event: unknown, ctx: ExtensionContext) => unknown;
type CommandHandler = (args: string, ctx: ExtensionContext) => Promise<void>;

interface FakeTool {
  renderCall: (
    args: { plan: string },
    theme: {
      fg: (color: string, text: string) => string;
      bold: (text: string) => string;
    },
  ) => { render: (width: number) => readonly string[] };
  execute: (
    id: string,
    params: { plan: string },
    signal: AbortSignal | undefined,
    onUpdate: unknown,
    ctx: ExtensionContext,
  ) => Promise<{
    details?: unknown;
    isError?: boolean;
    content?: { type: string; text?: string }[];
  }>;
}

interface Entry {
  type: string;
  customType?: string;
  data?: unknown;
}

const BASE_ACTIVE = [
  "read",
  "bash",
  "write",
  "edit",
  "grep",
  "find",
  "ls",
  "Skill",
  "AskUserQuestion",
  "TodoWrite",
  "Agent",
];

const SAFE_ACTIVE = [
  "read",
  "bash",
  "grep",
  "find",
  "ls",
  "Skill",
  "AskUserQuestion",
  "TodoWrite",
  "Agent",
  EXIT_PLAN_MODE_TOOL,
];

function toolInfo(
  name: string,
  options: { readOnly?: boolean; reachesTools?: boolean } = {},
): ToolInfo {
  return {
    name,
    description: name,
    parameters: Type.Object({}),
    exposure: "direct",
    sourceInfo: {
      path: `test:${name}`,
      source: "test",
      scope: "temporary",
      origin: "top-level",
    },
    ...(options.readOnly ? { annotations: { readOnlyHint: true } } : {}),
    ...(options.reachesTools ? { reachesTools: () => "all" as const } : {}),
  };
}

const ALL_TOOLS = [
  "read",
  "bash",
  "write",
  "edit",
  "grep",
  "find",
  "ls",
  "Skill",
  "AskUserQuestion",
  "TodoWrite",
  "Agent",
  EXIT_PLAN_MODE_TOOL,
].map((name) => toolInfo(name));

class FakePi {
  active: string[];
  allTools: ToolInfo[];
  entries: Entry[] = [];
  flag = false;
  handlers = new Map<string, Handler[]>();
  commands = new Map<string, CommandHandler>();
  tool: FakeTool | undefined;

  constructor(
    active: string[] = BASE_ACTIVE,
    allTools: ToolInfo[] = ALL_TOOLS,
  ) {
    this.active = [...active];
    this.allTools = allTools;
  }

  registerFlag(): void {}
  registerShortcut(): void {}

  registerCommand(name: string, options: { handler: CommandHandler }): void {
    this.commands.set(name, options.handler);
  }

  registerTool(definition: unknown): void {
    this.tool = definition as FakeTool;
  }

  on(event: string, handler: Handler): () => void {
    const handlers = this.handlers.get(event) ?? [];
    handlers.push(handler);
    this.handlers.set(event, handlers);
    return () => {};
  }

  getFlag(name: string): boolean {
    return name === "plan" ? this.flag : false;
  }

  getActiveTools(): string[] {
    return [...this.active];
  }

  setActiveTools(names: string[]): void {
    this.active = [...names];
  }

  getAllTools(): ToolInfo[] {
    return this.allTools;
  }

  appendEntry(customType: string, data?: unknown): void {
    this.entries.push({ type: "custom", customType, data });
  }

  sendMessage(message: {
    customType: string;
    content: unknown;
    display?: boolean;
  }): void {
    this.entries.push({
      type: "custom_message",
      customType: message.customType,
      data: message,
    });
  }

  handler(event: string): Handler {
    const handler = this.handlers.get(event)?.[0];
    if (!handler) throw new Error(`missing handler: ${event}`);
    return handler;
  }

  command(name: string): CommandHandler {
    const handler = this.commands.get(name);
    if (!handler) throw new Error(`missing command: ${name}`);
    return handler;
  }
}

interface ContextOptions {
  branch?: Entry[];
  hasUI?: boolean;
  selectChoice?: string;
  confirm?: boolean;
  notices?: string[];
  cwd?: string;
}

function makeContext(options: ContextOptions = {}): ExtensionContext {
  const branch = options.branch ?? [];
  return {
    cwd: options.cwd ?? "/tmp",
    hasUI: options.hasUI ?? true,
    mode: "tui",
    sessionManager: { getBranch: () => branch },
    ui: {
      setStatus: () => {},
      notify: (message: string) => options.notices?.push(message),
      select: async () =>
        options.selectChoice ?? "Approve and start implementing",
      editor: async () => undefined,
      confirm: async () => options.confirm ?? true,
      theme: { fg: (_color: string, text: string) => text },
    },
  } as unknown as ExtensionContext;
}

function stateEntry(active: boolean, previousTools?: string[]): Entry {
  return {
    type: "custom",
    customType: "plan-mode",
    data: previousTools ? { active, previousTools } : { active },
  };
}

const contextEntry: Entry = {
  type: "custom_message",
  customType: "plan-mode-context",
};

const offEntry: Entry = {
  type: "custom_message",
  customType: "plan-mode-off",
};

function lastState(pi: FakePi): unknown {
  return [...pi.entries]
    .reverse()
    .find(
      (entry) => entry.type === "custom" && entry.customType === "plan-mode",
    )?.data;
}

function setup(pi: FakePi = new FakePi()): {
  pi: FakePi;
  ctx: ExtensionContext;
} {
  registerPlanMode(pi as unknown as ExtensionAPI);
  return { pi, ctx: makeContext() };
}

describe("plan mode orchestration", () => {
  test("enters and exits with the captured tool set", async () => {
    const { pi, ctx } = setup();
    await pi.command("plan")("on", ctx);

    expect(pi.active).toEqual(SAFE_ACTIVE);
    expect(lastState(pi)).toMatchObject({
      active: true,
      previousTools: BASE_ACTIVE,
    });
    expect(
      pi.entries.some(
        (entry) =>
          entry.type === "custom_message" &&
          entry.customType === "plan-mode-context",
      ),
    ).toBe(true);

    await pi.command("plan")("off", ctx);

    expect(pi.active).toEqual(BASE_ACTIVE);
    expect(lastState(pi)).toEqual({ active: false });
    expect(
      pi.entries.some(
        (entry) =>
          entry.type === "custom_message" &&
          entry.customType === "plan-mode-off",
      ),
    ).toBe(true);
  });

  test("restores the pre-plan set after resuming into plan mode", async () => {
    const pi = new FakePi([
      "read",
      "bash",
      "grep",
      "find",
      "ls",
      "Skill",
      "AskUserQuestion",
      "TodoWrite",
      "Agent",
      EXIT_PLAN_MODE_TOOL,
    ]);
    const ctx = makeContext({
      branch: [stateEntry(true, BASE_ACTIVE), contextEntry],
    });
    registerPlanMode(pi as unknown as ExtensionAPI);

    await pi.handler("session_start")(
      { type: "session_start", reason: "resume" },
      ctx,
    );
    expect(pi.active).toEqual(SAFE_ACTIVE);

    await pi.command("plan")("off", ctx);
    expect(pi.active).toEqual(BASE_ACTIVE);
  });

  test("restores common write tools when an old session has no previousTools", async () => {
    const pi = new FakePi([
      "read",
      "bash",
      "grep",
      "find",
      "ls",
      "Skill",
      "AskUserQuestion",
      "TodoWrite",
      "Agent",
      EXIT_PLAN_MODE_TOOL,
    ]);
    const ctx = makeContext({ branch: [stateEntry(true), contextEntry] });
    registerPlanMode(pi as unknown as ExtensionAPI);

    await pi.handler("session_start")(
      { type: "session_start", reason: "resume" },
      ctx,
    );
    await pi.command("plan")("off", ctx);

    expect([...pi.active].sort()).toEqual([...BASE_ACTIVE].sort());
  });

  test("stored off state beats --plan on resume", async () => {
    const pi = new FakePi();
    pi.flag = true;
    const ctx = makeContext({ branch: [stateEntry(false), offEntry] });
    registerPlanMode(pi as unknown as ExtensionAPI);

    await pi.handler("session_start")(
      { type: "session_start", reason: "resume" },
      ctx,
    );

    expect(pi.active).toEqual(BASE_ACTIVE);
  });

  test("--plan enters and persists when there is no stored state", async () => {
    const pi = new FakePi();
    pi.flag = true;
    const ctx = makeContext();
    registerPlanMode(pi as unknown as ExtensionAPI);

    await pi.handler("session_start")(
      { type: "session_start", reason: "startup" },
      ctx,
    );

    expect(pi.active).toEqual(SAFE_ACTIVE);
    expect(lastState(pi)).toMatchObject({
      active: true,
      previousTools: BASE_ACTIVE,
    });
  });

  test("blocks mutating and unknown tools while allowing read-only ones", async () => {
    const allTools = [
      ...ALL_TOOLS,
      toolInfo("mcp__docs__read", { readOnly: true }),
      toolInfo("mcp__fs__write"),
      toolInfo("codemode", { reachesTools: true }),
    ];
    const { pi, ctx } = setup(new FakePi(BASE_ACTIVE, allTools));
    await pi.command("plan")("on", ctx);
    const call = pi.handler("tool_call");

    expect(
      await call({ type: "tool_call", toolName: "write", input: {} }, ctx),
    ).toMatchObject({ block: true });
    expect(
      await call({ type: "tool_call", toolName: "read", input: {} }, ctx),
    ).toBeUndefined();
    expect(
      await call(
        { type: "tool_call", toolName: "mcp__fs__write", input: {} },
        ctx,
      ),
    ).toMatchObject({ block: true });
    expect(
      await call(
        { type: "tool_call", toolName: "mcp__docs__read", input: {} },
        ctx,
      ),
    ).toBeUndefined();
    expect(
      await call({ type: "tool_call", toolName: "codemode", input: {} }, ctx),
    ).toMatchObject({ block: true });
    expect(
      await call(
        {
          type: "tool_call",
          toolName: "Agent",
          input: { isolation: "worktree" },
        },
        ctx,
      ),
    ).toMatchObject({ block: true });
    expect(
      await call({ type: "tool_call", toolName: "Agent", input: {} }, ctx),
    ).toBeUndefined();
    expect(
      await call(
        { type: "tool_call", toolName: "bash", input: { command: "ls" } },
        ctx,
      ),
    ).toBeUndefined();
    expect(
      await call(
        {
          type: "tool_call",
          toolName: "bash",
          input: { command: "rm -rf /" },
        },
        ctx,
      ),
    ).toMatchObject({ block: true });
  });

  test("ExitPlanMode approval restores tools and records the transition", async () => {
    const { pi, ctx } = setup();
    await pi.command("plan")("on", ctx);
    const tool = pi.tool;
    if (!tool) throw new Error("ExitPlanMode was not registered");

    const result = await tool.execute(
      "call-1",
      { plan: "# Plan: test" },
      undefined,
      undefined,
      ctx,
    );

    expect(result.details).toMatchObject({
      approved: true,
      cancelled: false,
    });
    expect(pi.active).toEqual(BASE_ACTIVE);
    expect(lastState(pi)).toEqual({ active: false });
  });

  test("ExitPlanMode in a non-interactive session stays in plan mode", async () => {
    const { pi, ctx } = setup();
    await pi.command("plan")("on", ctx);
    const tool = pi.tool;
    if (!tool) throw new Error("ExitPlanMode was not registered");

    const result = await tool.execute(
      "call-1",
      { plan: "# Plan: test" },
      undefined,
      undefined,
      makeContext({ hasUI: false }),
    );

    expect(result.isError).toBeUndefined();
    expect(result.content?.[0]?.text).toContain("non-interactive");
    expect(pi.active).toContain(EXIT_PLAN_MODE_TOOL);
  });

  test("keeps an empty pre-plan tool set instead of restoring write tools", async () => {
    const pi = new FakePi([]);
    const ctx = makeContext({ branch: [stateEntry(true, []), contextEntry] });
    registerPlanMode(pi as unknown as ExtensionAPI);

    await pi.handler("session_start")(
      { type: "session_start", reason: "resume" },
      ctx,
    );
    await pi.command("plan")("off", ctx);

    expect(pi.active).toEqual([]);
  });

  test("derives the plan tool set from the saved snapshot on resume", async () => {
    const allTools = [
      ...ALL_TOOLS,
      toolInfo("mcp__docs__read", { readOnly: true }),
      toolInfo("mcp__other__read", { readOnly: true }),
    ];
    const pi = new FakePi([...BASE_ACTIVE, "mcp__other__read"], allTools);
    const ctx = makeContext({
      branch: [
        stateEntry(true, [...BASE_ACTIVE, "mcp__docs__read"]),
        contextEntry,
      ],
    });
    registerPlanMode(pi as unknown as ExtensionAPI);

    await pi.handler("session_start")(
      { type: "session_start", reason: "resume" },
      ctx,
    );

    expect(pi.active).toContain("mcp__docs__read");
    expect(pi.active).not.toContain("mcp__other__read");
  });

  test("keeps the captured tool set when navigating to an off branch", async () => {
    const captured = [
      "read",
      "bash",
      "grep",
      "find",
      "ls",
      "Skill",
      "AskUserQuestion",
      "TodoWrite",
      "Agent",
      "mcp__fs__write",
    ];
    const allTools = [...ALL_TOOLS, toolInfo("mcp__fs__write")];
    const pi = new FakePi(captured, allTools);
    registerPlanMode(pi as unknown as ExtensionAPI);
    await pi.command("plan")("on", makeContext());

    await pi.handler("session_tree")(
      { type: "session_tree" },
      makeContext({ branch: [stateEntry(false)] }),
    );

    expect(pi.active).toEqual(captured);
  });

  test("shows the full plan in the approval review", () => {
    const { pi } = setup();
    const tool = pi.tool;
    if (!tool) throw new Error("ExitPlanMode was not registered");
    initTheme("dark", false);

    const lines = tool
      .renderCall(
        { plan: "# Plan: ship it\n\n## Order of work\n1. edit `src/a.ts`" },
        { fg: (_color, text) => text, bold: (text) => text },
      )
      .render(80)
      .join("\n");

    expect(lines).toContain("Order of work");
    expect(lines).toContain("src/a.ts");
  });

  test("warns about background agents that predate plan mode", async () => {
    const notices: string[] = [];
    const { pi } = setup();
    setBackgroundAgentCounter(() => 2);
    try {
      await pi.command("plan")("on", makeContext({ notices }));
    } finally {
      setBackgroundAgentCounter(() => 0);
    }

    expect(notices.some((n) => n.includes("2 background agents"))).toBe(true);
  });

  test("keeps the captured tools when navigating between plan branches", async () => {
    const captured = [...BASE_ACTIVE, "mcp__fs__write"];
    const allTools = [...ALL_TOOLS, toolInfo("mcp__fs__write")];
    const pi = new FakePi(captured, allTools);
    registerPlanMode(pi as unknown as ExtensionAPI);
    await pi.command("plan")("on", makeContext());

    await pi.handler("session_tree")(
      { type: "session_tree" },
      makeContext({ branch: [stateEntry(true), contextEntry] }),
    );
    await pi.command("plan")("off", makeContext());

    expect(pi.active).toEqual(captured);
  });

  test("warns about background agents only when plan mode turns on", async () => {
    const notices: string[] = [];
    const { pi } = setup();
    setBackgroundAgentCounter(() => 1);
    try {
      const ctx = makeContext({ notices });
      await pi.command("plan")("on", ctx);
      await pi.command("plan")("on", ctx);
    } finally {
      setBackgroundAgentCounter(() => 0);
    }

    expect(notices.filter((n) => n.includes("background agent"))).toHaveLength(
      1,
    );
    expect(notices.some((n) => n.includes("already on"))).toBe(true);
  });

  test("does not overwrite a plan.md symlink", async () => {
    const dir = mkdtempSync(join(tmpdir(), "plan-mode-"));
    try {
      const other = join(dir, "other.md");
      writeFileSync(other, "keep");
      symlinkSync(other, join(dir, "plan.md"));
      const { pi } = setup();
      await pi.command("plan")("on", makeContext());
      const tool = pi.tool;
      if (!tool) throw new Error("ExitPlanMode was not registered");

      const result = await tool.execute(
        "call-1",
        { plan: "# Plan: test" },
        undefined,
        undefined,
        makeContext({
          cwd: dir,
          selectChoice: "Approve, save plan.md, and start implementing",
        }),
      );

      expect(readFileSync(other, "utf8")).toBe("keep");
      expect(result.content?.[0]?.text).toContain("symbolic link");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
