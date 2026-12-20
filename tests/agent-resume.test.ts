import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { registerAgent } from "../src/agent-tool.ts";
import { PLAN_MODE_ENTRY } from "../src/plan-mode-state.ts";
import { registerPlanMode } from "../src/plan-mode.ts";
import { gitEnv } from "../src/worktree.ts";

const FAKE_PI = `#!/bin/sh
echo "ARGS $*" >> "$FAKE_LOG"
read -r line
echo "STDIN $line" >> "$FAKE_LOG"
case "$line" in *fail*) exit 1 ;; esac
while [ $# -gt 0 ]; do
  case "$1" in --session-dir) dir=$2 ;; --session-id) sid=$2 ;; esac
  shift
done
: > "$dir/t_$sid.jsonl"
case "$line" in *slow*) sleep 1 ;; esac
echo '{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"done"}],"stopReason":"stop"}}'
`;

const models = [
  { provider: "vendora", id: "parent-1" },
  { provider: "vendora", id: "alpha" },
  { provider: "vendorb", id: "beta" },
];

const root = mkdtempSync(join(tmpdir(), "pi-resume-test-"));
const logPath = join(root, "log");
const saved = {
  PATH: process.env.PATH,
  PI_CODING_AGENT_DIR: process.env.PI_CODING_AGENT_DIR,
  FAKE_LOG: process.env.FAKE_LOG,
};

beforeAll(() => {
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "pi"), FAKE_PI);
  chmodSync(join(root, "bin", "pi"), 0o755);
  mkdirSync(join(root, "agent"));
  process.env.PATH = `${join(root, "bin")}:${saved.PATH ?? ""}`;
  process.env.PI_CODING_AGENT_DIR = join(root, "agent");
  process.env.FAKE_LOG = logPath;
});

afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

type Execute = (
  id: string,
  params: Record<string, unknown>,
  signal: undefined,
  onUpdate: undefined,
  ctx: unknown,
) => Promise<{
  content: Array<{ text: string }>;
  details: { taskId?: string; model?: string; status: string };
  isError?: boolean;
}>;

function setup(config: object = {}, cwd = root) {
  const state = { trusted: false };
  writeFileSync(
    join(root, "agent", "claude-compat.json"),
    JSON.stringify({
      models: { judge: ["vendora/alpha", "vendorb/beta"] },
      ...config,
    }),
  );
  writeFileSync(logPath, "");
  const tools = new Map<
    string,
    { execute: Execute; defaultActive?: boolean }
  >();
  const handlers = new Map<
    string,
    Array<(event?: unknown, ctx?: unknown) => unknown>
  >();
  const commands = new Map<
    string,
    { handler: (args: string, ctx: unknown) => Promise<void> | void }
  >();
  const flags = new Map<string, boolean | string>();
  const entries: Array<{ type: string; customType?: string; data?: unknown }> =
    [];
  let activeTools: string[] = [];
  let branch: unknown[] = [];
  const notices: Array<{ customType: string; content: string }> = [];
  const pi = {
    registerTool: (tool: {
      name: string;
      execute: Execute;
      defaultActive?: boolean;
    }) => tools.set(tool.name, tool),
    registerCommand: (
      name: string,
      command: {
        handler: (args: string, ctx: unknown) => Promise<void> | void;
      },
    ) => commands.set(name, command),
    registerShortcut() {},
    registerFlag(
      name: string,
      options: { type: "boolean" | "string"; default?: boolean | string },
    ) {
      if (!flags.has(name) && options.default !== undefined)
        flags.set(name, options.default);
    },
    getFlag: (name: string) => flags.get(name),
    appendEntry(customType: string, data?: unknown) {
      entries.push({ type: "custom", customType, data });
    },
    on: (name: string, handler: (event?: unknown, ctx?: unknown) => unknown) =>
      handlers.set(name, [...(handlers.get(name) ?? []), handler]),
    getActiveTools: () => [...activeTools],
    setActiveTools(names: string[]) {
      activeTools = [...names];
    },
    getAllTools: () => [],
    getCommands: () => [],
    sendMessage: (message: { customType: string; content: string }) =>
      notices.push(message),
  };
  registerAgent(pi as never);
  registerPlanMode(pi as never);
  const ctx = {
    cwd,
    thinkingLevel: "off",
    model: models[0],
    isProjectTrusted: () => state.trusted,
    modelRegistry: { getAvailable: () => models, getAll: () => models },
    sessionManager: { getBranch: () => branch, getSessionId: () => "s" },
  };
  const call = (name: string, params: Record<string, unknown>) => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`${name} is not registered`);
    return tool.execute("call", params, undefined, undefined, ctx);
  };
  return {
    tools,
    state,
    notices,
    entries,
    commands,
    call,
    setBranch: (next: unknown[]) => {
      branch = next;
    },
    shutdown: () => {
      for (const handler of handlers.get("session_shutdown") ?? []) handler();
    },
    killAll: () =>
      commands.get("agents")?.handler("", {
        mode: "tui",
        ui: { notify() {}, select: async () => "Kill all" },
      }),
    log: () => readFileSync(logPath, "utf8").trim().split("\n"),
  };
}

async function until(done: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !done(); i++)
    await new Promise((resolve) => setTimeout(resolve, 25));
  if (!done()) throw new Error("timed out");
}

const agentParams = (extra: Record<string, unknown> = {}) => ({
  description: "d",
  prompt: "first task",
  subagent_type: "Explore",
  ...extra,
});

function argOf(argsLine: string | undefined, flag: string): string | undefined {
  const parts = (argsLine ?? "").split(" ");
  return parts[parts.indexOf(flag) + 1];
}

describe("agent ids and SendMessage", () => {
  test("SendMessage is registered inactive, like the other Claude tools", () => {
    const { tools } = setup();
    expect(tools.get("SendMessage")?.defaultActive).toBe(false);
  });

  test("a foreground agent returns an id and spawns on a persisted session", async () => {
    const { call, log } = setup();
    const result = await call("Agent", agentParams());
    expect(result.details.taskId).toBe("agent-1");
    expect(result.content[0]?.text).toContain("Agent id: agent-1");
    const args = log()[0];
    expect(argOf(args, "--session-id")).toBe("agent-1");
    expect(args).not.toContain("--no-session");
  });

  test("ids count up across foreground and background agents", async () => {
    const { call, notices } = setup();
    const first = await call("Agent", agentParams());
    const second = await call(
      "Agent",
      agentParams({ run_in_background: true }),
    );
    expect(first.details.taskId).toBe("agent-1");
    expect(second.details.taskId).toBe("agent-2");
    expect(second.content[0]?.text).toContain("Agent agent-2 (Explore)");
    await until(() => notices.length === 1);
  });

  test("SendMessage resumes a finished agent on the same session and model", async () => {
    const { call, log, notices } = setup();
    await call("Agent", agentParams({ model: "judge" }));
    const resumed = await call("SendMessage", {
      to: "agent-1",
      message: "follow up",
    });
    expect(resumed.isError).toBeUndefined();
    expect(resumed.content[0]?.text).toContain(
      "Agent agent-1 (Explore) resumed in the background",
    );
    await until(() => notices.length === 1);

    const [first, firstStdin, second, secondStdin] = log();
    expect(argOf(second, "--session-id")).toBe(argOf(first, "--session-id"));
    expect(argOf(second, "--session-dir")).toBe(argOf(first, "--session-dir"));
    expect(argOf(first, "--model")).toBe("vendora/alpha");
    expect(argOf(second, "--model")).toBe("vendora/alpha");
    expect(firstStdin).toBe("STDIN Task: first task");
    expect(secondStdin).toBe("STDIN Task: follow up");
    expect(notices[0]?.customType).toBe("agent-result");
    expect(notices[0]?.content).toContain(
      "Background subagent agent-1 (Explore) completed.",
    );
    expect(notices[0]?.content).toContain("Model: vendora/alpha");
  });

  test("a resume does not advance the role rotation", async () => {
    const { call, log, notices } = setup();
    await call("Agent", agentParams({ model: "judge" }));
    await call("SendMessage", { to: "agent-1", message: "again" });
    await until(() => notices.length === 1);
    await call("Agent", agentParams({ model: "judge" }));
    const models = log()
      .filter((line) => line.startsWith("ARGS"))
      .map((line) => argOf(line, "--model"));
    expect(models).toEqual(["vendora/alpha", "vendora/alpha", "vendorb/beta"]);
  });

  test("a resumed agent can be resumed again", async () => {
    const { call, log, notices } = setup();
    await call("Agent", agentParams());
    await call("SendMessage", { to: "agent-1", message: "two" });
    await until(() => notices.length === 1);
    await call("SendMessage", { to: "agent-1", message: "three" });
    await until(() => notices.length === 2);
    const sessions = log()
      .filter((line) => line.startsWith("ARGS"))
      .map((line) => argOf(line, "--session-id"));
    expect(sessions).toEqual(["agent-1", "agent-1", "agent-1"]);
  });

  test("a message to a running agent returns an error and starts nothing", async () => {
    const { call, log, notices } = setup();
    await call(
      "Agent",
      agentParams({ prompt: "slow", run_in_background: true }),
    );
    const result = await call("SendMessage", {
      to: "agent-1",
      message: "hurry",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Agent agent-1 is still running");
    await until(() => notices.length === 1);
    expect(log().filter((line) => line.startsWith("ARGS"))).toHaveLength(1);
  });

  test("an unknown id lists the agents that exist", async () => {
    const { call } = setup();
    await call("Agent", agentParams());
    const result = await call("SendMessage", { to: "agent-9", message: "hi" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "Unknown agent: agent-9. Known agents: agent-1.",
    );
  });

  test("a name shared by two agents is ambiguous and names both ids", async () => {
    const { call, log } = setup();
    await call("Agent", agentParams());
    await call("Agent", agentParams());
    const result = await call("SendMessage", { to: "explore", message: "hi" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "explore matches 2 agents (agent-1, agent-2). Send to one agent id.",
    );
    expect(log().filter((line) => line.startsWith("ARGS"))).toHaveLength(2);
  });

  test("a name held by one agent addresses it", async () => {
    const { call, notices } = setup();
    await call("Agent", agentParams({ subagent_type: "general-purpose" }));
    const result = await call("SendMessage", {
      to: "general-purpose",
      message: "hi",
    });
    expect(result.isError).toBeUndefined();
    await until(() => notices.length === 1);
  });

  test("a resume counts against the live-agent limit", async () => {
    const { call, notices } = setup({ background: { maxTotal: 1 } });
    await call("Agent", agentParams());
    await call(
      "Agent",
      agentParams({ prompt: "slow", run_in_background: true }),
    );
    const result = await call("SendMessage", { to: "agent-1", message: "hi" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Too many subagents (1)");
    await until(() => notices.length === 1);
  });

  test("a resume cancelled while queued leaves the first run's worktree in place", async () => {
    const repo = mkdtempSync(join(root, "repo-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: repo,
        stdio: "ignore",
        env: gitEnv(),
      });
    git("init");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    writeFileSync(join(repo, "f"), "x");
    git("add", ".");
    git("commit", "-m", "init");

    const { call, notices, killAll } = setup(
      { background: { maxConcurrent: 1 } },
      repo,
    );
    await call(
      "Agent",
      agentParams({ isolation: "worktree", run_in_background: true }),
    );
    await until(() => notices.length === 1);
    const worktree = /Worktree: (\S+)/.exec(notices[0]?.content ?? "")?.[1];
    expect(worktree && existsSync(worktree)).toBe(true);

    await call(
      "Agent",
      agentParams({ prompt: "slow", run_in_background: true }),
    );
    const resumed = await call("SendMessage", { to: "agent-1", message: "x" });
    expect(resumed.details.status).toBe("queued");
    await killAll();
    await until(() => notices.length === 3);
    expect(worktree && existsSync(worktree)).toBe(true);
  });

  test("an agent cancelled before it ever ran cannot be resumed", async () => {
    const { call, notices, killAll } = setup({
      background: { maxConcurrent: 1 },
    });
    await call(
      "Agent",
      agentParams({ prompt: "slow", run_in_background: true }),
    );
    const queued = await call(
      "Agent",
      agentParams({ run_in_background: true }),
    );
    expect(queued.details.status).toBe("queued");
    await killAll();
    await until(() => notices.length === 2);
    const result = await call("SendMessage", { to: "agent-2", message: "hi" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toStartWith("Unknown agent: agent-2.");
  });

  test("an agent whose first run produced no turn cannot be resumed", async () => {
    const { call } = setup();
    const first = await call("Agent", agentParams({ prompt: "fail" }));
    expect(first.details.status).toBe("failed");
    const result = await call("SendMessage", { to: "agent-1", message: "hi" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toStartWith("Unknown agent: agent-1.");
  });

  test("an agent whose session file is gone cannot be resumed", async () => {
    const { call, log } = setup();
    await call("Agent", agentParams());
    const sessionDir = argOf(log()[0], "--session-dir") ?? "";
    rmSync(join(sessionDir, "t_agent-1.jsonl"));
    const result = await call("SendMessage", { to: "agent-1", message: "hi" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "Agent agent-1 has no session file left to resume.",
    );
  });

  test("a resume takes trust from the current session, not the first run", async () => {
    const { call, state, log, notices } = setup();
    await call("Agent", agentParams());
    state.trusted = true;
    await call("SendMessage", { to: "agent-1", message: "again" });
    await until(() => notices.length === 1);
    const argv = log().filter((line) => line.startsWith("ARGS"));
    expect(argv[0]).toContain("--no-approve");
    expect(argv[1]).toContain("--approve");
    expect(argv[1]).not.toContain("--no-approve");
  });

  test("ids are forgotten at shutdown and the session directory is removed", async () => {
    const { call, shutdown, log } = setup();
    await call("Agent", agentParams());
    const sessionDir = argOf(log()[0], "--session-dir") ?? "";
    expect(existsSync(sessionDir)).toBe(true);
    shutdown();
    expect(existsSync(sessionDir)).toBe(false);
    const result = await call("SendMessage", { to: "agent-1", message: "hi" });
    expect(result.content[0]?.text).toBe(
      "Unknown agent: agent-1. Known agents: none.",
    );
  });

  test("plan mode forces read-only child tools and refuses worktrees", async () => {
    const { call, log, setBranch } = setup();
    mkdirSync(join(root, "agent", "agents"), { recursive: true });
    writeFileSync(
      join(root, "agent", "agents", "writer.md"),
      "---\nname: writer\ndescription: Writes\ntools: edit, write, bash\n---\nYou write.\n",
    );
    setBranch([
      {
        type: "custom",
        customType: PLAN_MODE_ENTRY,
        data: { enabled: true, removedTools: ["edit", "write"] },
      },
    ]);
    const first = await call("Agent", agentParams({ subagent_type: "writer" }));
    const second = await call(
      "Agent",
      agentParams({ subagent_type: "general-purpose" }),
    );
    expect(first.isError).toBeUndefined();
    expect(second.isError).toBeUndefined();
    const argc = log().filter((line) => line.startsWith("ARGS"));
    expect(argc).toHaveLength(2);
    for (const args of argc) {
      expect(argOf(args, "--tools")).toBe("read,grep,find,ls");
      expect(args).toContain("--no-mcp");
      expect(argOf(args, "--exclude-tools")).toBe(
        "AskUserQuestion,TodoWrite,Agent,SendMessage,ExitPlanMode",
      );
    }
    const refused = await call(
      "Agent",
      agentParams({
        subagent_type: "general-purpose",
        isolation: "worktree",
      }),
    );
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain(
      "Plan mode refuses isolation: worktree",
    );
    expect(log().filter((line) => line.startsWith("ARGS"))).toHaveLength(2);
  });

  test("plan mode refuses to start while a background agent is running", async () => {
    const { call, commands, shutdown } = setup();
    await call(
      "Agent",
      agentParams({
        prompt: "slow",
        subagent_type: "general-purpose",
        run_in_background: true,
      }),
    );
    const notices: Array<{ message: string; type?: string | undefined }> = [];
    const plan = commands.get("plan");
    if (!plan) throw new Error("plan command was not registered");
    await plan.handler("", {
      mode: "tui",
      hasUI: true,
      ui: {
        notify(message: string, type?: string) {
          notices.push({ message, type });
        },
        setStatus() {},
      },
      sessionManager: { getBranch: () => [], getSessionId: () => "s" },
    });
    expect(notices.at(-1)?.message).toContain(
      "Cannot enter plan mode while subagents are running",
    );
    shutdown();
  });
});
