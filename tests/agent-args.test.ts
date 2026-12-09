import { describe, expect, test } from "bun:test";

import type { AgentDefinition } from "../src/agent-definitions.ts";
import { buildAgentArgs, emptyUsage } from "../src/agent-runner.ts";
import { childToolList, resultText } from "../src/agent-tool.ts";

describe("agent argv", () => {
  test("builds an explicit, non-interactive child invocation", () => {
    const args = buildAgentArgs({
      model: "opencode/deepseek-v4.1-flash",
      thinkingLevel: "high",
      tools: ["read", "grep", "find", "ls"],
      promptPath: "/tmp/prompt.md",
      approve: true,
    });
    expect(args).toEqual([
      "--mode",
      "json",
      "-p",
      "--no-session",
      "--model",
      "opencode/deepseek-v4.1-flash",
      "--thinking",
      "high",
      "--tools",
      "read,grep,find,ls",
      "--exclude-tools",
      "AskUserQuestion,TodoWrite,Agent",
      "--approve",
      "--append-system-prompt",
      "/tmp/prompt.md",
    ]);
  });

  test("uses --no-approve when the parent is not trusted", () => {
    const args = buildAgentArgs({ approve: false });
    expect(args).toContain("--no-approve");
    expect(args).not.toContain("--approve");
  });

  test("omits optional model, thinking, tools, and prompt flags", () => {
    const args = buildAgentArgs({ approve: false });
    expect(args).not.toContain("--model");
    expect(args).not.toContain("--thinking");
    expect(args).not.toContain("--tools");
    expect(args).not.toContain("--append-system-prompt");
  });

  test("fails closed for an explicit empty tool list and restricted agents disable MCP", () => {
    const args = buildAgentArgs({ tools: [], noMcp: true, approve: false });
    expect(args).toContain("--no-tools");
    expect(args).toContain("--no-mcp");
  });

  test("puts the worktree path and branch in model-facing content", () => {
    const text = resultText(
      "Explore",
      {
        status: "completed",
        output: "done",
        usage: emptyUsage(),
        turns: 1,
        toolCalls: 1,
        durationMs: 100,
      },
      undefined,
      {
        path: "/tmp/wt",
        branch: "pi-agent/x-1234",
        repoRoot: "/repo",
        parentDir: "/tmp",
      },
    );
    expect(text).toContain("Worktree: /tmp/wt (pi-agent/x-1234)");
  });

  test("preserves an empty parent tool set instead of widening to defaults", () => {
    const agent: AgentDefinition = {
      name: "general-purpose",
      description: "x",
      systemPrompt: "",
      source: "builtin",
    };
    expect(
      childToolList(agent, ["Agent", "TodoWrite", "AskUserQuestion"], false),
    ).toEqual([]);
    expect(childToolList(agent, ["read", "Agent"], false)).toEqual(["read"]);
    expect(
      childToolList({ ...agent, tools: ["read", "grep"] }, ["edit"], false),
    ).toEqual(["read", "grep"]);
    expect(
      childToolList(agent, ["read", "bash", "write", "Skill", "Agent"], true),
    ).toEqual(["read", "Skill"]);
    expect(
      childToolList({ ...agent, tools: ["read", "write", "grep"] }, [], true),
    ).toEqual(["read", "grep"]);
  });
});
