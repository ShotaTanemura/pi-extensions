import { describe, expect, test } from "bun:test";

import { rewriteSkillAlias } from "../src/input-aliases.ts";

describe("input aliases", () => {
  test("rewrites me-grill aliases", () => {
    expect(rewriteSkillAlias("/me-grill")).toBe("/skill:me-grill");
    expect(rewriteSkillAlias("/me-grill design a cache")).toBe(
      "/skill:me-grill design a cache",
    );
    expect(rewriteSkillAlias("  /me-grill-with-docs x")).toBe(
      "/skill:me-grill-with-docs x",
    );
    expect(rewriteSkillAlias("/ME-GRILL x")).toBe("/skill:me-grill x");
    expect(rewriteSkillAlias("/no-comments src/a.ts")).toBe(
      "/skill:no-comments src/a.ts",
    );
    expect(rewriteSkillAlias("/me-feedback something broke")).toBe(
      "/skill:me-feedback something broke",
    );
  });

  test("rewrites every supported me-stack command", () => {
    for (const command of [
      "me-mode",
      "me-help",
      "me-feedback",
      "me-grill",
      "me-grill-with-docs",
      "how",
      "why",
      "architect",
      "arena",
      "interrogate",
      "swarm",
      "tdd",
      "unslop",
      "teach",
      "reflect",
      "recall",
      "figure-it-out",
      "technical-writing",
      "no-comments",
      "domain-modeling",
      "bro",
      "correct",
      "blast-radius",
      "create-verification-skill",
      "maintain-verification-skill",
      "show-me-your-work",
      "benchmark-checklist",
      "typescript-best-practices",
    ]) {
      expect(rewriteSkillAlias(`/${command} arg`)).toBe(
        `/skill:${command} arg`,
      );
    }
  });

  test("leaves other input untouched", () => {
    expect(rewriteSkillAlias("/todos")).toBeUndefined();
    expect(rewriteSkillAlias("hello")).toBeUndefined();
    expect(rewriteSkillAlias("/me-grilling")).toBeUndefined();
  });
});
