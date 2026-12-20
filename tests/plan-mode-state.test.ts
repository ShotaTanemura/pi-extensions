import { describe, expect, test } from "bun:test";

import {
  PLAN_MODE_ENTRY,
  reconstructPlanMode,
} from "../src/plan-mode-state.ts";

function entry(data: unknown) {
  return { type: "custom", customType: PLAN_MODE_ENTRY, data };
}

describe("plan mode state reconstruction", () => {
  test("an absent entry means plan mode is off", () => {
    expect(reconstructPlanMode([])).toEqual({
      found: false,
      enabled: false,
      removedTools: [],
    });
  });

  test("only the last plan-mode entry on the branch wins", () => {
    const result = reconstructPlanMode([
      entry({ enabled: true, removedTools: ["edit", "write"] }),
      { type: "message", customType: "other", data: { enabled: false } },
      entry({ enabled: false, removedTools: [] }),
      entry({
        enabled: true,
        removedTools: ["edit", "edit", 7, ""],
        plan: "1. Ship",
      }),
    ]);
    expect(result).toEqual({
      found: true,
      enabled: true,
      removedTools: ["edit"],
      plan: "1. Ship",
    });
  });

  test("a disabled entry still counts as found so the startup flag does not reopen it", () => {
    const result = reconstructPlanMode([
      entry({ enabled: false, removedTools: ["edit"] }),
    ]);
    expect(result.found).toBe(true);
    expect(result.enabled).toBe(false);
    expect(result.removedTools).toEqual(["edit"]);
  });

  test("malformed data stays off with no removed tools", () => {
    const result = reconstructPlanMode([entry(null)]);
    expect(result).toEqual({ found: true, enabled: false, removedTools: [] });
  });
});
