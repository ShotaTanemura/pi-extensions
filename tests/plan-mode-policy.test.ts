import { describe, expect, test } from "bun:test";

import {
  applyPlanFence,
  isToolAllowedInPlanMode,
  PLAN_CHILD_TOOLS,
  PLAN_MODE_CHILD_PROMPT,
  PLAN_MODE_TOOL,
  type PlanToolInfo,
  restoreAfterPlanFence,
} from "../src/plan-mode-policy.ts";

const builtin = (name: string): PlanToolInfo => ({
  name,
  sourceInfo: { source: "builtin" },
});
const extension = (name: string): PlanToolInfo => ({
  name,
  sourceInfo: { source: "extension" },
});

describe("plan mode tool policy", () => {
  test("allows built-in read-only tools and blocks built-in write tools", () => {
    expect(isToolAllowedInPlanMode(builtin("read"))).toBe(true);
    expect(isToolAllowedInPlanMode(builtin("grep"))).toBe(true);
    expect(isToolAllowedInPlanMode(builtin("find"))).toBe(true);
    expect(isToolAllowedInPlanMode(builtin("ls"))).toBe(true);
    expect(isToolAllowedInPlanMode(builtin("bash"))).toBe(true);
    expect(isToolAllowedInPlanMode(builtin("edit"))).toBe(false);
    expect(isToolAllowedInPlanMode(builtin("write"))).toBe(false);
    expect(isToolAllowedInPlanMode(builtin("powershell"))).toBe(false);
  });

  test("a built-in tool name from another source does not inherit the built-in allowance", () => {
    expect(isToolAllowedInPlanMode(extension("read"))).toBe(false);
    expect(isToolAllowedInPlanMode(extension("bash"))).toBe(false);
    expect(
      isToolAllowedInPlanMode({
        ...extension("read"),
        annotations: { readOnlyHint: true },
      }),
    ).toBe(false);
  });

  test("allows compat read-only tools and blocks SendMessage", () => {
    expect(isToolAllowedInPlanMode(extension("AskUserQuestion"))).toBe(true);
    expect(isToolAllowedInPlanMode(extension("Skill"))).toBe(true);
    expect(isToolAllowedInPlanMode(extension("TodoWrite"))).toBe(true);
    expect(isToolAllowedInPlanMode(extension("WebSearch"))).toBe(true);
    expect(isToolAllowedInPlanMode(extension("WebFetch"))).toBe(true);
    expect(isToolAllowedInPlanMode(extension("Agent"))).toBe(true);
    expect(isToolAllowedInPlanMode(extension("SendMessage"))).toBe(false);
    expect(isToolAllowedInPlanMode(extension(PLAN_MODE_TOOL))).toBe(true);
  });

  test("trusts readOnlyHint only without openWorldHint for unknown tools", () => {
    expect(
      isToolAllowedInPlanMode({
        ...extension("mcp__docs__search"),
        annotations: { readOnlyHint: true },
      }),
    ).toBe(true);
    expect(
      isToolAllowedInPlanMode({
        ...extension("mcp__docs__search"),
        annotations: { readOnlyHint: true, openWorldHint: true },
      }),
    ).toBe(false);
    expect(
      isToolAllowedInPlanMode({
        ...extension("mcp__docs__search"),
        annotations: { readOnlyHint: false },
      }),
    ).toBe(false);
    expect(isToolAllowedInPlanMode(extension("mcp__docs__search"))).toBe(false);
  });

  test("fences disallowed tools, keeps powershell active, and records removals", () => {
    const tools: PlanToolInfo[] = [
      builtin("read"),
      builtin("grep"),
      builtin("find"),
      builtin("ls"),
      builtin("bash"),
      builtin("powershell"),
      builtin("edit"),
      builtin("write"),
      extension("Agent"),
      extension("SendMessage"),
      extension("AskUserQuestion"),
      extension("Skill"),
      extension("WebFetch"),
      extension("mcp__write"),
      {
        ...extension("mcp__read"),
        annotations: { readOnlyHint: true },
      },
    ];
    const result = applyPlanFence(
      [
        "read",
        "bash",
        "powershell",
        "edit",
        "write",
        "Agent",
        "SendMessage",
        "AskUserQuestion",
        "WebFetch",
        "mcp__write",
        "mcp__read",
      ],
      tools,
    );
    expect(result.activeTools).toEqual([
      "read",
      "bash",
      "powershell",
      "Agent",
      "AskUserQuestion",
      "WebFetch",
      "mcp__read",
      PLAN_MODE_TOOL,
    ]);
    expect(result.removedTools).toEqual([
      "edit",
      "write",
      "SendMessage",
      "mcp__write",
    ]);
    expect(result.activeTools).not.toContain("Skill");
  });

  test("preserves earlier removals and records tools added mid-plan", () => {
    const first = applyPlanFence(
      ["read", "write"],
      [builtin("read"), builtin("write")],
    );
    const second = applyPlanFence(
      [...first.activeTools, "edit", "read"],
      [builtin("read"), builtin("edit"), builtin("write")],
      first.removedTools,
    );
    expect(second.removedTools).toEqual(["write", "edit"]);
    expect(second.activeTools).toContain(PLAN_MODE_TOOL);
    expect(second.activeTools).not.toContain("edit");
  });

  test("exit removes ExitPlanMode and re-adds exactly the removed tools", () => {
    expect(
      restoreAfterPlanFence(
        ["read", "bash", PLAN_MODE_TOOL, "Agent"],
        ["edit", "write", "mcp__write"],
      ),
    ).toEqual(["read", "bash", "Agent", "edit", "write", "mcp__write"]);
  });

  test("exports the plan-mode child fence and instruction", () => {
    expect(PLAN_CHILD_TOOLS).toEqual(["read", "grep", "find", "ls"]);
    expect(PLAN_MODE_CHILD_PROMPT.toLowerCase()).toContain("read-only");
  });
});
