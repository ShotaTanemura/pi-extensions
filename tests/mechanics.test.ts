import { describe, expect, test } from "bun:test";

import { MECHANICS } from "../index.ts";

const REQUIRED = [
  "Agent subagent_type",
  "Agent model",
  "Agent run_in_background",
  "Agent isolation worktree",
  "Agent resume and SendMessage",
  "nested agents",
  "plugin agents discovery",
  "AskUserQuestion",
  "TodoWrite",
  "WebSearch",
  "WebFetch",
  "Skill tool",
  "disable-model-invocation",
  "argument-hint",
  "$ARGUMENTS",
  "plan mode",
  "model roles",
  "hooks",
  "CLAUDE_PLUGIN_ROOT",
  "CLAUDE_PLUGIN_OPTION",
  "transcripts",
  "Monitor",
  "ScheduleWakeup",
  "background Bash notifications",
];

describe("mechanics list", () => {
  test("covers every required mechanic exactly once", () => {
    const names: string[] = MECHANICS.map((mechanic) => mechanic.name);
    expect(names.sort()).toEqual([...REQUIRED].sort());
  });

  test("gives each mechanic a known status", () => {
    for (const mechanic of MECHANICS) {
      expect(["full", "partial", "missing"]).toContain(mechanic.status);
    }
  });

  test("bun run mechanics prints the list as JSON", () => {
    const result = Bun.spawnSync(["bun", "run", "mechanics"], {
      cwd: `${import.meta.dir}/..`,
    });
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.stdout.toString())).toEqual(
      JSON.parse(JSON.stringify(MECHANICS)),
    );
  });
});
