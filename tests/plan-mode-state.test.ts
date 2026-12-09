import { beforeEach, describe, expect, test } from "bun:test";

import type { ToolInfo } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import {
  EXIT_PLAN_MODE_TOOL,
  isPlanModeActive,
  isPlanModeChildToolSet,
  isPlanModeToolAllowed,
  needsPlanOffMessage,
  normalModeTools,
  planModeChildTools,
  planModeTools,
  readPlanMode,
  setPlanModeActive,
} from "../src/plan-mode-state.ts";

beforeEach(() => setPlanModeActive(false));

const state = (active: boolean, previousTools?: string[]) => ({
  type: "custom",
  customType: "plan-mode",
  data: previousTools ? { active, previousTools } : { active },
});

const context = { type: "custom_message", customType: "plan-mode-context" };
const off = { type: "custom_message", customType: "plan-mode-off" };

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

describe("plan mode state", () => {
  test("removes mutating tools and adds ExitPlanMode", () => {
    const allTools = [
      toolInfo("read"),
      toolInfo("bash"),
      toolInfo("write"),
      toolInfo("edit"),
      toolInfo("grep"),
      toolInfo("find"),
      toolInfo("ls"),
      toolInfo("Skill"),
      toolInfo("AskUserQuestion"),
      toolInfo("TodoWrite"),
      toolInfo("Agent"),
      toolInfo("mcp__docs__read", { readOnly: true }),
      toolInfo("mcp__fs__write"),
      toolInfo("codemode", { reachesTools: true }),
      toolInfo(EXIT_PLAN_MODE_TOOL),
    ];
    expect(
      planModeTools(
        [
          "read",
          "write",
          "edit",
          "bash",
          "grep",
          "find",
          "ls",
          "Skill",
          "AskUserQuestion",
          "TodoWrite",
          "Agent",
          "mcp__docs__read",
          "mcp__fs__write",
          "codemode",
          EXIT_PLAN_MODE_TOOL,
        ],
        allTools,
      ),
    ).toEqual([
      "read",
      "bash",
      "grep",
      "find",
      "ls",
      "Skill",
      "AskUserQuestion",
      "TodoWrite",
      "Agent",
      "mcp__docs__read",
      EXIT_PLAN_MODE_TOOL,
    ]);
  });

  test("fails closed for unknown and tool-reaching tools", () => {
    const byName = new Map([
      ["mcp__docs__read", toolInfo("mcp__docs__read", { readOnly: true })],
      ["mcp__fs__write", toolInfo("mcp__fs__write")],
      ["codemode", toolInfo("codemode", { reachesTools: true })],
      ["custom", toolInfo("custom")],
    ]);
    expect(isPlanModeToolAllowed("read", undefined)).toBe(true);
    expect(isPlanModeToolAllowed("write", byName.get("mcp__fs__write"))).toBe(
      false,
    );
    expect(
      isPlanModeToolAllowed("mcp__docs__read", byName.get("mcp__docs__read")),
    ).toBe(true);
    expect(
      isPlanModeToolAllowed("mcp__fs__write", byName.get("mcp__fs__write")),
    ).toBe(false);
    expect(isPlanModeToolAllowed("codemode", byName.get("codemode"))).toBe(
      false,
    );
    expect(isPlanModeToolAllowed("custom", byName.get("custom"))).toBe(false);
    expect(isPlanModeToolAllowed(EXIT_PLAN_MODE_TOOL, undefined)).toBe(true);
  });

  test("removes ExitPlanMode when returning to normal mode", () => {
    expect(normalModeTools(["read", EXIT_PLAN_MODE_TOOL])).toEqual(["read"]);
  });

  test("restricts subagents to read-only tools", () => {
    expect(
      planModeChildTools([
        "read",
        "bash",
        "Skill",
        "write",
        "Agent",
        "grep",
        "read",
      ]),
    ).toEqual(["read", "Skill", "grep"]);
  });

  test("recognizes a plan-restricted subagent tool set", () => {
    expect(isPlanModeChildToolSet(["read", "grep"])).toBe(true);
    expect(isPlanModeChildToolSet([])).toBe(true);
    expect(isPlanModeChildToolSet(["read", "write"])).toBe(false);
    expect(isPlanModeChildToolSet(undefined)).toBe(false);
  });

  test("tracks the active flag", () => {
    expect(isPlanModeActive()).toBe(false);
    setPlanModeActive(true);
    expect(isPlanModeActive()).toBe(true);
  });

  test("reads the last state entry, previous tools, and message flags", () => {
    expect(readPlanMode([])).toEqual({
      storedActive: undefined,
      previousTools: undefined,
      contextSent: false,
      hasAnyContext: false,
      offSent: false,
    });

    expect(
      readPlanMode([
        state(true, ["read", "write"]),
        context,
        state(false),
        off,
      ]),
    ).toEqual({
      storedActive: false,
      previousTools: undefined,
      contextSent: false,
      hasAnyContext: true,
      offSent: true,
    });

    expect(
      readPlanMode([
        state(true, ["read", "write", "read"]),
        context,
        { type: "custom", customType: "something-else", data: {} },
      ]),
    ).toEqual({
      storedActive: true,
      previousTools: ["read", "write"],
      contextSent: true,
      hasAnyContext: true,
      offSent: false,
    });
  });

  test("keeps an explicitly stored empty tool list", () => {
    expect(readPlanMode([state(true, [])]).previousTools).toEqual([]);
    expect(readPlanMode([state(true)]).previousTools).toBeUndefined();
    expect(readPlanMode([state(true, [""])]).previousTools).toBeUndefined();
  });

  test("ignores malformed state entries", () => {
    expect(
      readPlanMode([
        { type: "custom", customType: "plan-mode", data: { active: "yes" } },
      ]).storedActive,
    ).toBeUndefined();
  });

  test("detects when a plan-off message is missing", () => {
    expect(needsPlanOffMessage(readPlanMode([]))).toBe(false);
    expect(needsPlanOffMessage(readPlanMode([context]))).toBe(true);
    expect(needsPlanOffMessage(readPlanMode([state(true), context]))).toBe(
      false,
    );
    expect(
      needsPlanOffMessage(readPlanMode([state(true), context, state(false)])),
    ).toBe(true);
    expect(
      needsPlanOffMessage(
        readPlanMode([state(true), context, state(false), off]),
      ),
    ).toBe(false);
  });
});
