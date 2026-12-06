import { describe, expect, test } from "bun:test";
import { rewriteSkillAlias } from "../src/input-aliases.ts";

describe("input aliases", () => {
  test("rewrites me-grill aliases", () => {
    expect(rewriteSkillAlias("/me-grill")).toBe("/skill:me-grill");
    expect(rewriteSkillAlias("/me-grill design a cache")).toBe("/skill:me-grill design a cache");
    expect(rewriteSkillAlias("  /me-grill-with-docs x")).toBe("/skill:me-grill-with-docs x");
    expect(rewriteSkillAlias("/ME-GRILL x")).toBe("/skill:me-grill x");
  });

  test("leaves other input untouched", () => {
    expect(rewriteSkillAlias("/todos")).toBeUndefined();
    expect(rewriteSkillAlias("hello")).toBeUndefined();
    expect(rewriteSkillAlias("/me-grilling")).toBeUndefined();
  });
});
