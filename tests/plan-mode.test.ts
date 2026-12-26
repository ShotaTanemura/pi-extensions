import { describe, expect, test } from "bun:test";

import { registerLazyActivation } from "../src/lazy-activation.ts";
import { PLAN_MODE_ENTRY } from "../src/plan-mode-state.ts";
import { registerPlanMode } from "../src/plan-mode.ts";

type Handler = (event: unknown, ctx: unknown) => unknown;

interface Entry {
  type: string;
  customType?: string;
  data?: unknown;
}

interface ToolDef {
  name: string;
  defaultActive?: boolean;
  annotations?: {
    readOnlyHint?: boolean;
    openWorldHint?: boolean;
  };
  execute?: (
    id: string,
    params: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onUpdate: undefined,
    ctx: unknown,
  ) => Promise<unknown>;
}

const BUILTINS = [
  "read",
  "grep",
  "find",
  "ls",
  "bash",
  "powershell",
  "edit",
  "write",
] as const;

const EXTENSION_TOOLS: Record<
  string,
  { annotations?: { readOnlyHint?: boolean; openWorldHint?: boolean } }
> = {
  AskUserQuestion: {},
  Skill: {},
  WebSearch: {},
  WebFetch: {},
  TodoWrite: {},
  Agent: {},
  SendMessage: {},
  mcpWrite: {},
  mcpRead: { annotations: { readOnlyHint: true } },
};

function fakePi(initialActive: string[] = ["read", "bash", "edit", "write"]) {
  let active = [...initialActive];
  let branch: Entry[] = [];
  const flags = new Map<string, boolean | string>();
  const handlers = new Map<string, Handler[]>();
  const tools = new Map<string, ToolDef>();
  const commands = new Map<
    string,
    { handler: (args: string, ctx: unknown) => Promise<void> | void }
  >();
  const shortcuts = new Map<
    string,
    { handler: (ctx: unknown) => Promise<void> | void }
  >();
  const sent: Array<{
    message: Record<string, unknown>;
    options: Record<string, unknown> | undefined;
  }> = [];

  const pi = {
    registerTool(tool: ToolDef) {
      tools.set(tool.name, tool);
      if (tool.defaultActive !== false) active.push(tool.name);
    },
    registerCommand(
      name: string,
      command: {
        handler: (args: string, ctx: unknown) => Promise<void> | void;
      },
    ) {
      commands.set(name, command);
    },
    registerShortcut(
      key: string,
      shortcut: { handler: (ctx: unknown) => Promise<void> | void },
    ) {
      shortcuts.set(key, shortcut);
    },
    registerFlag(name: string, options: { default?: boolean | string }) {
      if (!flags.has(name) && options.default !== undefined)
        flags.set(name, options.default);
    },
    getFlag: (name: string) => flags.get(name),
    appendEntry(customType: string, data?: unknown) {
      branch.push({ type: "custom", customType, data });
    },
    getActiveTools: () => [...active],
    setActiveTools(names: string[]) {
      active = [...names];
    },
    getAllTools: () => [
      ...BUILTINS.map((name) => ({
        name,
        sourceInfo: { source: "builtin" },
      })),
      ...Object.entries(EXTENSION_TOOLS).map(([name, extra]) => ({
        name,
        ...extra,
        sourceInfo: { source: "extension" },
      })),
      ...[...tools.values()].map((tool) => ({
        name: tool.name,
        annotations: tool.annotations,
        sourceInfo: { source: "extension" },
      })),
    ],
    getCommands: () => [
      {
        name: "skill:grilling",
        source: "skill",
        sourceInfo: { path: "/skills/grilling/SKILL.md" },
      },
    ],
    sendMessage(
      message: Record<string, unknown>,
      options?: Record<string, unknown>,
    ) {
      sent.push({ message, options });
    },
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler]);
    },
  };

  const emit = async (
    name: string,
    event: unknown = {},
    ctx: unknown = undefined,
  ) => {
    let result: unknown;
    for (const handler of handlers.get(name) ?? []) {
      const value = await handler(event, ctx);
      if (name === "tool_call" && value !== undefined && result === undefined)
        result = value;
    }
    return result;
  };

  return {
    pi,
    emit,
    tools,
    commands,
    shortcuts,
    sent,
    setBranch(entries: Entry[]) {
      branch = entries;
    },
    setActive(names: string[]) {
      active = [...names];
    },
    setFlag(name: string, value: boolean | string) {
      flags.set(name, value);
    },
    active: () => [...active],
    branch: () => branch,
  };
}

function makeCtx(
  state: ReturnType<typeof fakePi>,
  overrides: {
    mode?: "tui" | "rpc" | "json" | "print";
    hasUI?: boolean;
    custom?: () => Promise<unknown>;
    editor?: (title: string) => Promise<string | undefined>;
    select?: (
      title: string,
      options: string[],
      selectOptions?: {
        signal?: AbortSignal | undefined;
        blockedKind?: string | undefined;
      },
    ) => Promise<string | undefined>;
    branch?: Entry[];
  } = {},
) {
  const notices: Array<{ message: string; type?: string | undefined }> = [];
  const statuses = new Map<string, string | undefined>();
  const selectCalls: Array<{
    title: string;
    options: string[];
    signal?: AbortSignal | undefined;
    blockedKind?: string | undefined;
  }> = [];
  const editorTitles: string[] = [];
  const mode = overrides.mode ?? "tui";
  const hasUI = overrides.hasUI ?? (mode !== "print" && mode !== "json");
  const ctx = {
    cwd: "/work",
    mode,
    hasUI,
    ui: {
      notify(message: string, type?: string) {
        notices.push({ message, type });
      },
      setStatus(key: string, value: string | undefined) {
        statuses.set(key, value);
      },
      async custom() {
        return overrides.custom
          ? await overrides.custom()
          : { action: "cancel" };
      },
      async select(
        title: string,
        options: string[],
        selectOptions?: {
          signal?: AbortSignal | undefined;
          blockedKind?: string | undefined;
        },
      ) {
        selectCalls.push({
          title,
          options: [...options],
          signal: selectOptions?.signal,
          blockedKind: selectOptions?.blockedKind,
        });
        return overrides.select
          ? await overrides.select(title, options, selectOptions)
          : undefined;
      },
      async editor(title: string) {
        editorTitles.push(title);
        return overrides.editor ? await overrides.editor(title) : undefined;
      },
    },
    sessionManager: {
      getBranch: () => overrides.branch ?? state.branch(),
      getSessionId: () => "session-1",
    },
    modelRegistry: { getAll: () => [], getAvailable: () => [] },
  };
  return { ctx: ctx as never, notices, statuses, selectCalls, editorTitles };
}

function textOf(result: unknown): string {
  const content = (result as { content?: Array<{ text?: string }> } | undefined)
    ?.content;
  return content?.map((part) => part.text ?? "").join("") ?? "";
}

function detailsOf(result: unknown): Record<string, unknown> {
  return (
    (result as { details?: Record<string, unknown> } | undefined)?.details ?? {}
  );
}

async function toggle(state: ReturnType<typeof fakePi>, ctx: unknown) {
  const command = state.commands.get("plan");
  if (!command) throw new Error("plan command was not registered");
  await command.handler("", ctx);
}

async function exitPlan(
  state: ReturnType<typeof fakePi>,
  ctx: unknown,
  plan: string,
  signal?: AbortSignal,
) {
  const tool = state.tools.get("ExitPlanMode");
  if (!tool?.execute) throw new Error("ExitPlanMode was not registered");
  return tool.execute("call", { plan }, signal, undefined, ctx);
}

function toolCall(toolName: string, input: Record<string, unknown> = {}) {
  return { type: "tool_call", toolCallId: "call-1", toolName, input };
}

describe("plan mode", () => {
  test("entering fences write tools, SendMessage and unknown MCP tools", async () => {
    const state = fakePi([
      "read",
      "bash",
      "powershell",
      "edit",
      "write",
      "AskUserQuestion",
      "SendMessage",
      "mcpWrite",
      "mcpRead",
    ]);
    registerPlanMode(state.pi as never);
    const { ctx, notices, statuses } = makeCtx(state);

    await toggle(state, ctx);
    expect(state.active()).toEqual([
      "read",
      "bash",
      "powershell",
      "AskUserQuestion",
      "mcpRead",
      "ExitPlanMode",
    ]);
    expect(notices.at(-1)?.message).toContain("Plan mode enabled");
    expect(statuses.get("plan-mode")).toBe("Plan mode");
    expect(state.branch().at(-1)).toMatchObject({
      type: "custom",
      customType: PLAN_MODE_ENTRY,
    });
    expect(state.branch().at(-1)?.data).toMatchObject({
      enabled: true,
      removedTools: ["edit", "write", "SendMessage", "mcpWrite"],
    });

    expect(await state.emit("tool_call", toolCall("edit"), ctx)).toMatchObject({
      block: true,
    });
    expect(
      await state.emit("tool_call", toolCall("SendMessage"), ctx),
    ).toMatchObject({ block: true });
    expect(
      await state.emit("tool_call", toolCall("mcpWrite"), ctx),
    ).toMatchObject({ block: true });
    expect(
      await state.emit("tool_call", toolCall("read", { path: "x" }), ctx),
    ).toBeUndefined();
    expect(
      await state.emit(
        "tool_call",
        toolCall("bash", { command: "ls -la" }),
        ctx,
      ),
    ).toBeUndefined();
    expect(
      await state.emit(
        "tool_call",
        toolCall("bash", { command: "rm -rf x" }),
        ctx,
      ),
    ).toMatchObject({ block: true });
    expect(
      await state.emit(
        "tool_call",
        toolCall("powershell", { command: "ls" }),
        ctx,
      ),
    ).toMatchObject({ block: true });
    expect(
      await state.emit(
        "tool_call",
        toolCall("Agent", { isolation: "worktree" }),
        ctx,
      ),
    ).toMatchObject({ block: true });
    expect(
      await state.emit("tool_call", toolCall("Agent"), ctx),
    ).toBeUndefined();
    expect(
      await state.emit(
        "tool_call",
        toolCall("WebFetch", { url: "https://example.com" }),
        ctx,
      ),
    ).toBeUndefined();

    const original = [
      "read",
      "bash",
      "powershell",
      "edit",
      "write",
      "AskUserQuestion",
      "SendMessage",
      "mcpWrite",
      "mcpRead",
    ];
    await toggle(state, ctx);
    expect([...state.active()].sort()).toEqual([...original].sort());
    expect(state.active()).not.toContain("ExitPlanMode");
    expect(statuses.get("plan-mode")).toBeUndefined();
    expect(state.branch().at(-1)?.data).toMatchObject({
      enabled: false,
      removedTools: [],
    });
  });

  test("lazy activation during plan mode stays fenced and restores on exit", async () => {
    const state = fakePi(["read", "bash", "edit", "write"]);
    registerLazyActivation(state.pi as never);
    registerPlanMode(state.pi as never);
    const { ctx } = makeCtx(state);

    await toggle(state, ctx);
    expect(state.active()).toEqual(["read", "bash", "ExitPlanMode"]);
    await state.emit(
      "input",
      { text: "/skill:grilling", source: "interactive" },
      ctx,
    );

    const active = state.active();
    for (const name of [
      "read",
      "bash",
      "Skill",
      "AskUserQuestion",
      "Agent",
      "TodoWrite",
      "WebSearch",
      "WebFetch",
      "ExitPlanMode",
    ]) {
      expect(active).toContain(name);
    }
    expect(active).not.toContain("SendMessage");
    expect(active).not.toContain("edit");
    expect(active).not.toContain("write");

    await toggle(state, ctx);
    expect(state.active()).toContain("SendMessage");
    expect(state.active()).toContain("edit");
    expect(state.active()).toContain("write");
    expect(state.active()).not.toContain("ExitPlanMode");
  });

  test("--plan starts plan mode only when the branch has no entry", async () => {
    const fresh = fakePi(["read", "bash", "edit", "write"]);
    fresh.setFlag("plan", true);
    registerPlanMode(fresh.pi as never);
    const freshCtx = makeCtx(fresh);
    await fresh.emit(
      "session_start",
      { type: "session_start", reason: "startup" },
      freshCtx.ctx,
    );
    expect(fresh.active()).toContain("ExitPlanMode");
    expect(fresh.active()).not.toContain("edit");

    const saved = fakePi(["read", "bash", "edit", "write"]);
    saved.setFlag("plan", true);
    saved.setBranch([
      {
        type: "custom",
        customType: PLAN_MODE_ENTRY,
        data: { enabled: false, removedTools: [] },
      },
    ]);
    registerPlanMode(saved.pi as never);
    const savedCtx = makeCtx(saved);
    await saved.emit(
      "session_start",
      { type: "session_start", reason: "resume" },
      savedCtx.ctx,
    );
    expect(saved.active()).not.toContain("ExitPlanMode");
    expect(saved.active()).toContain("edit");
  });

  test("session_tree restores plan mode in both directions", async () => {
    const state = fakePi(["read", "bash", "edit", "write"]);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);

    const offCtx = makeCtx(state, {
      branch: [
        {
          type: "custom",
          customType: PLAN_MODE_ENTRY,
          data: { enabled: false, removedTools: [] },
        },
      ],
    });
    await state.emit(
      "session_tree",
      { type: "session_tree", newLeafId: "off" },
      offCtx.ctx,
    );
    expect(offCtx.statuses.get("plan-mode")).toBeUndefined();
    expect(state.active()).toContain("edit");
    expect(state.active()).not.toContain("ExitPlanMode");

    const onCtx = makeCtx(state, {
      branch: [
        {
          type: "custom",
          customType: PLAN_MODE_ENTRY,
          data: { enabled: true, removedTools: ["edit", "write"] },
        },
      ],
    });
    await state.emit(
      "session_tree",
      { type: "session_tree", newLeafId: "on" },
      onCtx.ctx,
    );
    expect(onCtx.statuses.get("plan-mode")).toBe("Plan mode");
    expect(state.active()).not.toContain("edit");
    expect(state.active()).not.toContain("write");
    expect(state.active()).toContain("ExitPlanMode");
  });

  test("before_agent_start adds the plan-mode section only while active", async () => {
    const state = fakePi();
    registerPlanMode(state.pi as never);
    const { ctx } = makeCtx(state);
    const event = {
      type: "before_agent_start",
      messageType: "user",
      systemPromptOptions: { sections: { existing: "keep" } },
    };
    await state.emit("before_agent_start", event, ctx);
    expect(event.systemPromptOptions.sections).toEqual({ existing: "keep" });

    await toggle(state, ctx);
    await state.emit("before_agent_start", event, ctx);
    expect(
      (
        event.systemPromptOptions.sections as Record<string, string | undefined>
      )["plan-mode"],
    ).toContain("ExitPlanMode");

    await toggle(state, ctx);
    await state.emit("before_agent_start", event, ctx);
    expect(
      (
        event.systemPromptOptions.sections as Record<string, string | undefined>
      )["plan-mode"],
    ).toBeUndefined();
  });

  test.each(["json", "print"] as const)(
    "ExitPlanMode stays in plan mode in %s mode",
    async (mode) => {
      const state = fakePi();
      registerPlanMode(state.pi as never);
      const initial = makeCtx(state);
      await toggle(state, initial.ctx);
      const headless = makeCtx(state, { mode });
      const result = await exitPlan(state, headless.ctx, "1. Ship plan mode");
      expect(detailsOf(result).action).toBe("unavailable");
      expect(textOf(result)).toContain("interactive TUI");
      expect(state.active()).toContain("ExitPlanMode");
      expect(state.active()).not.toContain("edit");
      expect(state.branch().at(-1)?.data).toMatchObject({
        enabled: true,
        plan: "1. Ship plan mode",
      });
      expect(state.sent).toHaveLength(0);
    },
  );

  test("ExitPlanMode stays unavailable in RPC mode without a UI", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, { mode: "rpc", hasUI: false });
    const result = await exitPlan(state, review.ctx, "1. Ship plan mode");
    expect(detailsOf(result).action).toBe("unavailable");
    expect(textOf(result)).toContain("RPC client");
    expect(review.selectCalls).toHaveLength(0);
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.active()).not.toContain("edit");
    expect(state.sent).toHaveLength(0);
  });

  test("ExitPlanMode stays unavailable in RPC mode without dialog support", async () => {
    const state = fakePi();
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, { mode: "rpc" });
    const result = await exitPlan(state, review.ctx, "1. Ship plan mode");
    expect(detailsOf(result).action).toBe("unavailable");
    expect(textOf(result)).toContain("RPC client");
    expect(review.selectCalls).toHaveLength(0);
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.sent).toHaveLength(0);
  });

  test.each(["json", "print"] as const)(
    "ExitPlanMode stays unavailable in %s mode even with a UI shim",
    async (mode) => {
      const state = fakePi();
      state.setFlag("rpc-dialogs", true);
      registerPlanMode(state.pi as never);
      const initial = makeCtx(state);
      await toggle(state, initial.ctx);
      const headless = makeCtx(state, { mode, hasUI: true });
      const result = await exitPlan(state, headless.ctx, "1. Ship plan mode");
      expect(detailsOf(result).action).toBe("unavailable");
      expect(headless.selectCalls).toHaveLength(0);
      expect(state.active()).toContain("ExitPlanMode");
    },
  );

  test("TUI approval ignores the RPC dialog flag", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      custom: async () => ({ action: "execute" }),
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("execute");
    expect(review.selectCalls).toHaveLength(0);
  });

  test("TUI Execute leaves plan mode, restores tools and starts implementation", async () => {
    const state = fakePi();
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      custom: async () => ({ action: "execute" }),
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("execute");
    expect(textOf(result)).toContain("Plan approved");
    expect(state.active()).not.toContain("ExitPlanMode");
    expect(state.active()).toContain("edit");
    expect(state.active()).toContain("write");
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]?.message).toMatchObject({
      customType: "plan-approved",
    });
    expect(state.sent[0]?.options).toEqual({
      deliverAs: "followUp",
      triggerTurn: true,
    });
    expect(state.branch().at(-1)?.data).toMatchObject({
      enabled: false,
      removedTools: [],
      plan: "1. Add the module",
    });
    expect(review.statuses.get("plan-mode")).toBeUndefined();
  });

  test("TUI Refine returns feedback as the tool result and stays in plan mode", async () => {
    const state = fakePi();
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      custom: async () => ({ action: "refine" }),
      editor: async () => "split step 2",
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("refine");
    expect(textOf(result)).toContain("split step 2");
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.active()).not.toContain("edit");
    expect(state.sent).toHaveLength(0);
  });

  test("TUI empty refine feedback keeps its existing refine result", async () => {
    const state = fakePi();
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      custom: async () => ({ action: "refine" }),
      editor: async () => "   ",
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("refine");
    expect(detailsOf(result).feedback).toBe("   ");
    expect(state.active()).toContain("ExitPlanMode");
  });

  test("TUI refine abort keeps the discarded result", async () => {
    const state = fakePi();
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const controller = new AbortController();
    let editorStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      editorStarted = resolve;
    });
    let resolveFeedback: (value: string | undefined) => void = () => {};
    const review = makeCtx(state, {
      custom: async () => ({ action: "refine" }),
      editor: () => {
        editorStarted();
        return new Promise<string | undefined>((resolve) => {
          resolveFeedback = resolve;
        });
      },
    });
    const pending = exitPlan(
      state,
      review.ctx,
      "1. Add the module",
      controller.signal,
    );
    await started;
    controller.abort();
    resolveFeedback("split step 2");
    const result = await pending;
    expect(detailsOf(result).action).toBe("cancel");
    expect(textOf(result)).toContain("discarded");
    expect(state.sent).toHaveLength(0);
    expect(state.active()).toContain("ExitPlanMode");
  });

  test.each([
    ["keep", "keep planning"],
    ["cancel", "cancelled"],
  ] as const)("TUI %s keeps plan mode active", async (action, text) => {
    const state = fakePi();
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      custom: async () => ({ action }),
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe(action);
    expect(textOf(result).toLowerCase()).toContain(text);
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.active()).not.toContain("edit");
  });

  test("RPC Execute leaves plan mode, restores tools and starts implementation", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const plan = "1. Add the module\n2. Test it";
    const review = makeCtx(state, {
      mode: "rpc",
      select: async (_title, options) => {
        expect(options).toEqual([
          "Execute",
          "Keep planning",
          "Refine with feedback",
          "Cancel",
        ]);
        return "Execute";
      },
    });
    const result = await exitPlan(state, review.ctx, plan);
    const call = review.selectCalls[0];
    expect(call?.title).toContain(plan);
    expect(call?.title.toLowerCase()).toContain("review");
    expect(call?.blockedKind).toBe("permission");
    expect(detailsOf(result).action).toBe("execute");
    expect(textOf(result)).toContain("Plan approved");
    expect(state.active()).not.toContain("ExitPlanMode");
    expect(state.active()).toContain("edit");
    expect(state.active()).toContain("write");
    expect(state.sent).toHaveLength(1);
    expect(state.sent[0]?.message).toMatchObject({
      customType: "plan-approved",
    });
    expect(state.sent[0]?.options).toEqual({
      deliverAs: "followUp",
      triggerTurn: true,
    });
    expect(state.branch().at(-1)?.data).toMatchObject({
      enabled: false,
      removedTools: [],
      plan,
    });
    expect(review.statuses.get("plan-mode")).toBeUndefined();
  });

  test("RPC Keep planning keeps plan mode active", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => "Keep planning",
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("keep");
    expect(textOf(result).toLowerCase()).toContain("keep planning");
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.active()).not.toContain("edit");
    expect(state.sent).toHaveLength(0);
  });

  test("RPC Refine returns feedback and stays in plan mode", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => "Refine with feedback",
      editor: async () => "split step 2",
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(review.editorTitles[0]?.toLowerCase()).toContain("refine");
    expect(detailsOf(result).action).toBe("refine");
    expect(textOf(result)).toContain("split step 2");
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.active()).not.toContain("edit");
    expect(state.sent).toHaveLength(0);
  });

  test("RPC Cancel keeps plan mode active", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => "Cancel",
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("cancel");
    expect(textOf(result).toLowerCase()).toContain("cancelled");
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.active()).not.toContain("edit");
    expect(state.sent).toHaveLength(0);
  });

  test("RPC cancelled selection keeps plan mode active", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => undefined,
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("cancel");
    expect(textOf(result).toLowerCase()).toContain("cancelled");
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.active()).not.toContain("edit");
    expect(state.sent).toHaveLength(0);
  });

  test("RPC empty refine feedback keeps planning without treating it as feedback", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => "Refine with feedback",
      editor: async () => "   \n  ",
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("keep");
    expect(detailsOf(result).feedback).toBeUndefined();
    expect(textOf(result).toLowerCase()).toContain("feedback");
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.active()).not.toContain("edit");
    expect(state.sent).toHaveLength(0);
  });

  test("RPC refine cancelled at the editor cancels the review", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => "Refine with feedback",
      editor: async () => undefined,
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("cancel");
    expect(textOf(result).toLowerCase()).toContain("cancelled");
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.sent).toHaveLength(0);
  });

  test("RPC unknown review choice cancels the review", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => "Bogus",
    });
    const result = await exitPlan(state, review.ctx, "1. Add the module");
    expect(detailsOf(result).action).toBe("cancel");
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.sent).toHaveLength(0);
  });

  test("RPC review forwards the abort signal and releases pending approval", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const controller = new AbortController();
    const review = makeCtx(state, {
      mode: "rpc",
      select: () => new Promise<string | undefined>(() => {}),
    });
    const pending = exitPlan(
      state,
      review.ctx,
      "1. Add the module",
      controller.signal,
    );
    await Promise.resolve();
    expect(review.selectCalls[0]?.signal).toBe(controller.signal);
    expect(review.selectCalls[0]?.blockedKind).toBe("permission");
    controller.abort();
    const result = await pending;
    expect(detailsOf(result).action).toBe("cancel");
    expect(textOf(result).toLowerCase()).toContain("cancelled");
    expect(state.sent).toHaveLength(0);

    const retry = makeCtx(state, {
      mode: "rpc",
      select: async () => "Keep planning",
    });
    const retryResult = await exitPlan(state, retry.ctx, "1. Add the module");
    expect(detailsOf(retryResult).action).toBe("keep");
  });

  test("RPC Execute resolved after abort still cancels", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const controller = new AbortController();
    let resolveSelection: (value: string | undefined) => void = () => {};
    const review = makeCtx(state, {
      mode: "rpc",
      select: () =>
        new Promise<string | undefined>((resolve) => {
          resolveSelection = resolve;
        }),
    });
    const pending = exitPlan(
      state,
      review.ctx,
      "1. Add the module",
      controller.signal,
    );
    await Promise.resolve();
    controller.abort();
    resolveSelection("Execute");
    const result = await pending;
    expect(detailsOf(result).action).toBe("cancel");
    expect(state.sent).toHaveLength(0);
    expect(state.active()).toContain("ExitPlanMode");
    expect(state.active()).not.toContain("edit");
  });

  test("RPC review aborts while the refine editor is pending", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const controller = new AbortController();
    let editorStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      editorStarted = resolve;
    });
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => "Refine with feedback",
      editor: () => {
        editorStarted();
        return new Promise<string | undefined>(() => {});
      },
    });
    const pending = exitPlan(
      state,
      review.ctx,
      "1. Add the module",
      controller.signal,
    );
    await started;
    controller.abort();
    const result = await pending;
    expect(detailsOf(result).action).toBe("cancel");
    expect(textOf(result).toLowerCase()).toContain("cancelled");
    expect(state.sent).toHaveLength(0);

    const retry = makeCtx(state, {
      mode: "rpc",
      select: async () => "Keep planning",
    });
    const retryResult = await exitPlan(state, retry.ctx, "1. Add the module");
    expect(detailsOf(retryResult).action).toBe("keep");
  });

  test("RPC review discards feedback after a session change during the editor", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    let editorStarted: () => void = () => {};
    const started = new Promise<void>((resolve) => {
      editorStarted = resolve;
    });
    let resolveFeedback: (value: string | undefined) => void = () => {};
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => "Refine with feedback",
      editor: () => {
        editorStarted();
        return new Promise<string | undefined>((resolve) => {
          resolveFeedback = resolve;
        });
      },
    });
    const pending = exitPlan(state, review.ctx, "1. Add the module");
    await started;
    await state.emit("session_tree", {}, makeCtx(state, { mode: "rpc" }).ctx);
    resolveFeedback("split step 2");
    const result = await pending;
    expect(detailsOf(result).action).toBe("cancel");
    expect(textOf(result)).toContain("discarded");
    expect(state.sent).toHaveLength(0);
    expect(state.active()).toContain("ExitPlanMode");
  });

  test("RPC select rejection releases pending approval", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => {
        throw new Error("dialog failed");
      },
    });
    let failure: unknown;
    try {
      await exitPlan(state, review.ctx, "1. Add the module");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("dialog failed");
    expect(state.active()).toContain("ExitPlanMode");

    const retry = makeCtx(state, {
      mode: "rpc",
      select: async () => "Keep planning",
    });
    const retryResult = await exitPlan(state, retry.ctx, "1. Add the module");
    expect(detailsOf(retryResult).action).toBe("keep");
  });

  test("RPC editor rejection releases pending approval", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    const review = makeCtx(state, {
      mode: "rpc",
      select: async () => "Refine with feedback",
      editor: async () => {
        throw new Error("editor failed");
      },
    });
    let failure: unknown;
    try {
      await exitPlan(state, review.ctx, "1. Add the module");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("editor failed");
    expect(state.active()).toContain("ExitPlanMode");

    const retry = makeCtx(state, {
      mode: "rpc",
      select: async () => "Keep planning",
    });
    const retryResult = await exitPlan(state, retry.ctx, "1. Add the module");
    expect(detailsOf(retryResult).action).toBe("keep");
  });

  test("an RPC review discarded after a session change cannot execute", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    let resolveSelection: (value: string | undefined) => void = () => {};
    const review = makeCtx(state, {
      mode: "rpc",
      select: () =>
        new Promise<string | undefined>((resolve) => {
          resolveSelection = resolve;
        }),
    });
    const pending = exitPlan(state, review.ctx, "1. Add the module");
    await Promise.resolve();
    await state.emit("session_tree", {}, makeCtx(state, { mode: "rpc" }).ctx);
    resolveSelection("Execute");
    const result = await pending;
    expect(detailsOf(result).action).toBe("cancel");
    expect(textOf(result)).toContain("discarded");
    expect(state.sent).toHaveLength(0);
    expect(state.active()).toContain("ExitPlanMode");
  });

  test("an RPC pending review blocks toggling and a second ExitPlanMode", async () => {
    const state = fakePi();
    state.setFlag("rpc-dialogs", true);
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    let resolveSelection: (value: string | undefined) => void = () => {};
    const review = makeCtx(state, {
      mode: "rpc",
      select: () =>
        new Promise<string | undefined>((resolve) => {
          resolveSelection = resolve;
        }),
    });
    const pending = exitPlan(state, review.ctx, "1. Add the module");
    await Promise.resolve();
    const toggleCtx = makeCtx(state, { mode: "rpc" });
    await toggle(state, toggleCtx.ctx);
    expect(state.active()).toContain("ExitPlanMode");
    expect(toggleCtx.notices.at(-1)?.message).toContain(
      "Plan review is in progress",
    );
    expect(
      await state.emit("tool_call", toolCall("ExitPlanMode"), toggleCtx.ctx),
    ).toMatchObject({ block: true });
    resolveSelection("Keep planning");
    const result = await pending;
    expect(detailsOf(result).action).toBe("keep");
  });

  test("a pending review blocks toggling and a second ExitPlanMode", async () => {
    const state = fakePi();
    registerPlanMode(state.pi as never);
    const initial = makeCtx(state);
    await toggle(state, initial.ctx);
    let resolveReview: (value: { action: string }) => void = () => {};
    const review = makeCtx(state, {
      custom: () =>
        new Promise<{ action: string }>((resolve) => {
          resolveReview = resolve;
        }),
    });
    const pending = exitPlan(state, review.ctx, "1. Add the module");
    await Promise.resolve();
    const toggleCtx = makeCtx(state);
    await toggle(state, toggleCtx.ctx);
    expect(state.active()).toContain("ExitPlanMode");
    expect(toggleCtx.notices.at(-1)?.message).toContain(
      "Plan review is in progress",
    );
    expect(
      await state.emit("tool_call", toolCall("ExitPlanMode"), toggleCtx.ctx),
    ).toMatchObject({ block: true });
    resolveReview({ action: "keep" });
    const result = await pending;
    expect(detailsOf(result).action).toBe("keep");
  });
});
