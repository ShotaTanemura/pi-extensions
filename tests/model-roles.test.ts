import { describe, expect, test } from "bun:test";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import {
  backgroundLimits,
  findModel,
  modelSpec,
  resolveModel,
  roleForAlias,
} from "../src/model-roles.ts";

const parent = { provider: "opencode", id: "deepseek-v4.1-flash" };
const judgment = { provider: "opencode", id: "deepseek-v4-pro" };
const claudeOpus = { provider: "other", id: "claude-opus-5-5" };
const available = [parent, judgment, claudeOpus];

const ctx = {
  model: parent,
  modelRegistry: { getAvailable: () => available },
} as unknown as ExtensionContext;

describe("model roles", () => {
  test("maps Claude role words to roles, not Claude model IDs", () => {
    expect(roleForAlias("opus")).toBe("judgment");
    expect(roleForAlias("sonnet")).toBe("worker");
    expect(roleForAlias("haiku")).toBe("explorer");
    expect(roleForAlias("deepseek-v4-pro")).toBeUndefined();
  });

  test("defaults a role to the active model, never to a model named like the alias", () => {
    const resolved = resolveModel(ctx, "opus", {});
    expect(resolved.model?.provider).toBe(parent.provider);
    expect(resolved.model?.id).toBe(parent.id);
    expect(resolved.note).toBeUndefined();
  });

  test("uses a configured role override", () => {
    const resolved = resolveModel(ctx, "opus", {
      models: { judgment: "opencode/deepseek-v4-pro" },
    });
    expect(resolved.model?.provider).toBe(judgment.provider);
    expect(resolved.model?.id).toBe(judgment.id);
    expect(resolved.role).toBe("judgment");
  });

  test("falls back to the active model when a role override is unavailable", () => {
    const resolved = resolveModel(ctx, "opus", {
      models: { judgment: "missing/model" },
    });
    expect(resolved.model?.provider).toBe(parent.provider);
    expect(resolved.model?.id).toBe(parent.id);
    expect(resolved.note).toContain("unavailable");
  });

  test("resolves explicit provider/model IDs", () => {
    expect(findModel(ctx, "opencode/deepseek-v4-pro")?.id).toBe(judgment.id);
    expect(resolveModel(ctx, "opencode/deepseek-v4-pro").model?.id).toBe(
      judgment.id,
    );
  });

  test("rejects an unknown explicit model", () => {
    expect(resolveModel(ctx, "not/a-model").error).toContain("Unknown model");
  });

  test("formats a model spec", () => {
    expect(modelSpec(judgment as never)).toBe("opencode/deepseek-v4-pro");
  });

  test("clamps background limits", () => {
    expect(
      backgroundLimits({
        background: {
          maxConcurrent: 100,
          maxTotal: 1000,
          timeoutMs: 999999999,
        },
      }),
    ).toEqual({
      maxConcurrent: 8,
      maxTotal: 64,
      timeoutMs: 3600000,
    });
    expect(backgroundLimits({})).toEqual({
      maxConcurrent: 2,
      maxTotal: 16,
      timeoutMs: 600000,
    });
  });
});
