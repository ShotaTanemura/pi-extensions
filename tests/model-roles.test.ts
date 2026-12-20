import { describe, expect, test } from "bun:test";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { emptyUsage } from "../src/agent-runner.ts";
import { resultText } from "../src/agent-tool.ts";
import {
  backgroundLimits,
  type CompatConfig,
  findModel,
  type ModelRole,
  modelSpec,
  parseCompatConfig,
  registryProblems,
  resolveModel,
  roleForAlias,
} from "../src/model-roles.ts";

const parent = { provider: "opencode", id: "deepseek-v4.1-flash" };
const judgeA = { provider: "opencode", id: "deepseek-v4-pro" };
const judgeB = { provider: "openai", id: "gpt-5" };
const local = { provider: "ollama", id: "qwen3:32b" };
const available = [parent, judgeA, judgeB, local];
const unkeyed = { provider: "anthropic", id: "claude-opus-5-5" };

const ctx = {
  model: parent,
  modelRegistry: {
    getAvailable: () => available,
    getAll: () => [...available, unkeyed],
  },
} as unknown as ExtensionContext;

const panel = {
  models: {
    judge: ["opencode/deepseek-v4-pro", "openai/gpt-5", "ollama/qwen3:32b"],
  },
};

function spawn(
  count: number,
  config: CompatConfig,
  rotation = new Map<ModelRole, number>(),
) {
  return Array.from({ length: count }, () => {
    const resolved = resolveModel(ctx, "judge", config, rotation);
    return {
      spec: modelSpec(resolved.model),
      note: resolved.note,
    };
  });
}

describe("model roles", () => {
  test("maps role words and Claude aliases to roles, not Claude model IDs", () => {
    expect(roleForAlias("judge")).toBe("judge");
    expect(roleForAlias("worker")).toBe("worker");
    expect(roleForAlias("scout")).toBe("scout");
    expect(roleForAlias("opus")).toBe("judge");
    expect(roleForAlias("sonnet")).toBe("worker");
    expect(roleForAlias("haiku")).toBe("scout");
    expect(roleForAlias("deepseek-v4-pro")).toBeUndefined();
  });

  test("defaults every role to the active model, never to a model named like the alias", () => {
    for (const word of [
      "judge",
      "worker",
      "scout",
      "opus",
      "sonnet",
      "haiku",
    ]) {
      const resolved = resolveModel(
        ctx,
        word,
        {},
        new Map<ModelRole, number>(),
      );
      expect(modelSpec(resolved.model)).toBe("opencode/deepseek-v4.1-flash");
      expect(resolved.note).toBeUndefined();
    }
  });

  test("rotates a role through its list in order and wraps", () => {
    expect(spawn(5, panel).map((entry) => entry.spec)).toEqual([
      "opencode/deepseek-v4-pro",
      "openai/gpt-5",
      "ollama/qwen3:32b",
      "opencode/deepseek-v4-pro",
      "openai/gpt-5",
    ]);
  });

  test("an alias shares its role's rotation", () => {
    const rotation = new Map<ModelRole, number>();
    const first = resolveModel(ctx, "opus", panel, rotation);
    const second = resolveModel(ctx, "judge", panel, rotation);
    expect([modelSpec(first.model), modelSpec(second.model)]).toEqual([
      "opencode/deepseek-v4-pro",
      "openai/gpt-5",
    ]);
  });

  test("roles rotate independently", () => {
    const rotation = new Map<ModelRole, number>();
    const config = {
      models: {
        judge: ["openai/gpt-5", "ollama/qwen3:32b"],
        scout: ["ollama/qwen3:32b", "openai/gpt-5"],
      },
    };
    resolveModel(ctx, "judge", config, rotation);
    expect(modelSpec(resolveModel(ctx, "scout", config, rotation).model)).toBe(
      "ollama/qwen3:32b",
    );
  });

  test("a single-model list always resolves to that model", () => {
    const config = { models: { worker: ["openai/gpt-5"] } };
    const rotation = new Map<ModelRole, number>();
    for (let i = 0; i < 3; i++) {
      const resolved = resolveModel(ctx, "worker", config, rotation);
      expect(modelSpec(resolved.model)).toBe("openai/gpt-5");
      expect(resolved.role).toBe("worker");
    }
  });

  test("skips an unavailable model and keeps alternating over the rest", () => {
    const config = {
      models: {
        judge: [
          "anthropic/claude-opus-5-5",
          "openai/gpt-5",
          "ollama/qwen3:32b",
        ],
      },
    };
    const runs = spawn(3, config);
    expect(runs.map((entry) => entry.spec)).toEqual([
      "openai/gpt-5",
      "ollama/qwen3:32b",
      "openai/gpt-5",
    ]);
    expect(runs[0]?.note).toBe(
      "judge model anthropic/claude-opus-5-5 is unavailable and was skipped.",
    );
    expect(runs[1]?.note).toBeUndefined();
  });

  test("falls back to the active model with a note when the whole list is unavailable", () => {
    const resolved = resolveModel(
      ctx,
      "judge",
      { models: { judge: ["missing/a", "missing/b"] } },
      new Map<ModelRole, number>(),
    );
    expect(modelSpec(resolved.model)).toBe("opencode/deepseek-v4.1-flash");
    expect(resolved.note).toBe(
      "judge models missing/a, missing/b are unavailable; using opencode/deepseek-v4.1-flash.",
    );
  });

  test("states the launched provider/model in the result text", () => {
    const text = resultText("Explore", {
      status: "completed",
      output: "ok",
      usage: emptyUsage(),
      model: "openai/gpt-5",
      turns: 1,
      toolCalls: 0,
      durationMs: 5,
    });
    expect(text).toStartWith("Explore: completed (openai/gpt-5, 1 turns");
  });

  test("accepts a model string or a list in the config", () => {
    const { config, problems } = parseCompatConfig(
      JSON.stringify({
        models: { judge: " openai/gpt-5 ", worker: ["a/b", "c/d"] },
      }),
    );
    expect(problems).toEqual([]);
    expect(config.models).toEqual({
      judge: ["openai/gpt-5"],
      worker: ["a/b", "c/d"],
    });
  });

  test("reports config problems instead of dropping them silently", () => {
    const { config, problems } = parseCompatConfig(
      JSON.stringify({
        models: {
          judge: [],
          worker: ["no-slash"],
          scout: 3,
          opus: "a/b",
          judgment: "a/b",
        },
      }),
    );
    expect(config.models).toEqual({ judge: ["a/b"] });
    expect(problems).toEqual([
      "models.judge must be a provider/model string or a non-empty list of them.",
      'models.worker has "no-slash", which is not a provider/model id.',
      "models.scout must be a provider/model string or a non-empty list of them.",
      "models.opus is not a role. The roles are judge, worker, and scout.",
      "models.judgment is now models.judge. It still applies, unless models.judge is also set.",
    ]);
    expect(parseCompatConfig("{").problems[0]).toStartWith(
      "claude-compat.json is not valid JSON",
    );
    expect(parseCompatConfig("[]").problems).toEqual([
      "claude-compat.json must contain a JSON object.",
    ]);
  });

  test("reports invalid searxng entries and normalizes a trailing slash", () => {
    expect(
      parseCompatConfig(
        JSON.stringify({
          searxng: { url: "  http://127.0.0.1:8888/ " },
        }),
      ),
    ).toEqual({
      config: { searxng: { url: "http://127.0.0.1:8888" } },
      problems: [],
    });
    expect(parseCompatConfig(JSON.stringify({ searxng: {} }))).toEqual({
      config: {},
      problems: [],
    });
    expect(
      parseCompatConfig(JSON.stringify({ searxng: ["http://x"] })),
    ).toEqual({
      config: {},
      problems: ["searxng must be an object."],
      searchConfigProblem: "searxng must be an object.",
    });
    expect(
      parseCompatConfig(JSON.stringify({ searxng: { url: "" } })).problems,
    ).toEqual(["searxng.url must be a non-empty http(s) base URL."]);
    for (const url of [null, 123]) {
      expect(
        parseCompatConfig(JSON.stringify({ searxng: { url } })).problems,
      ).toEqual(["searxng.url must be a non-empty http(s) base URL."]);
    }
    for (const url of ["ftp://host", "http:///host"]) {
      const parsed = parseCompatConfig(JSON.stringify({ searxng: { url } }));
      expect(parsed.problems).toEqual([
        "searxng.url must be an http(s) base URL.",
      ]);
      expect(parsed.searchConfigProblem).toBe(
        "searxng.url must be an http(s) base URL.",
      );
    }
    for (const url of ["http://host/?a=1", "http://host/?", "http://host/#"]) {
      expect(
        parseCompatConfig(JSON.stringify({ searxng: { url } })).problems,
      ).toEqual([
        "searxng.url must be an http(s) base URL without a query or fragment.",
      ]);
    }
    for (const secret of [
      "http://user:pa/ss@host:9999",
      "http://user:se?cret@host",
      "http://user:a#b@host",
    ]) {
      const parsed = parseCompatConfig(
        JSON.stringify({ searxng: { url: secret } }),
      );
      expect(parsed.problems).toEqual([
        "searxng.url must be an http(s) base URL.",
      ]);
      expect(parsed.problems.join("\n")).not.toContain("secret");
      expect(parsed.problems.join("\n")).not.toContain("pa/ss");
      expect(parsed.problems.join("\n")).not.toContain("a#b");
    }
    const token = parseCompatConfig(
      JSON.stringify({ searxng: { url: "http://host/?token=secret123" } }),
    );
    expect(token.problems).toEqual([
      "searxng.url must be an http(s) base URL without a query or fragment.",
    ]);
    expect(token.problems.join("\n")).not.toContain("secret123");
    expect(
      parseCompatConfig(
        JSON.stringify({ searxng: { url: "http://user:secret@host:9999" } }),
      ),
    ).toEqual({
      config: { searxng: { url: "http://user:secret@host:9999" } },
      problems: [],
    });
    expect(
      parseCompatConfig(
        JSON.stringify({ searxng: { url: "ftp://user:secret@host" } }),
      ).problems,
    ).toEqual(["searxng.url must be an http(s) base URL."]);
  });

  test("marks config file errors as search config problems but leaves models problems separate", () => {
    expect(parseCompatConfig("{").searchConfigProblem).toStartWith(
      "claude-compat.json is not valid JSON",
    );
    expect(parseCompatConfig("[]").searchConfigProblem).toBe(
      "claude-compat.json must contain a JSON object.",
    );
    expect(
      parseCompatConfig(JSON.stringify({ models: { judge: [] } }))
        .searchConfigProblem,
    ).toBeUndefined();
  });

  test("honors the old role keys unless the new key is set", () => {
    const old = parseCompatConfig(
      JSON.stringify({ models: { judgment: "a/b", explorer: ["c/d"] } }),
    );
    expect(old.config.models).toEqual({ judge: ["a/b"], scout: ["c/d"] });
    expect(old.problems).toHaveLength(2);
    const both = parseCompatConfig(
      JSON.stringify({ models: { judgment: "a/b", judge: "e/f" } }),
    );
    expect(both.config.models).toEqual({ judge: ["e/f"] });
  });

  test("treats an inherited object key as an unknown role", () => {
    expect(
      parseCompatConfig(JSON.stringify({ models: { constructor: "a/b" } })),
    ).toEqual({
      config: {},
      problems: [
        "models.constructor is not a role. The roles are judge, worker, and scout.",
      ],
    });
  });

  test("names the unavailable models when there is no active model to fall back to", () => {
    const noParent = {
      ...ctx,
      model: undefined,
    } as unknown as ExtensionContext;
    expect(
      resolveModel(
        noParent,
        "judge",
        { models: { judge: ["missing/a"] } },
        new Map<ModelRole, number>(),
      ).error,
    ).toBe(
      "The judge models missing/a are unavailable and no active model can be used instead.",
    );
  });

  test("validates config entries against the registry", () => {
    expect(
      registryProblems(ctx, {
        models: {
          judge: ["openai/gpt-5", "missing/model", "anthropic/claude-opus-5-5"],
        },
      }),
    ).toEqual([
      "models.judge lists missing/model, which is not in the model registry.",
      "models.judge lists anthropic/claude-opus-5-5, which has no API key or login. It is skipped until one is set.",
    ]);
  });

  test("resolves explicit provider/model IDs", () => {
    expect(findModel(ctx, "opencode/deepseek-v4-pro")?.id).toBe(judgeA.id);
    expect(
      resolveModel(
        ctx,
        "opencode/deepseek-v4-pro",
        {},
        new Map<ModelRole, number>(),
      ).model?.id,
    ).toBe(judgeA.id);
  });

  test("rejects an unknown explicit model", () => {
    expect(
      resolveModel(ctx, "not/a-model", {}, new Map<ModelRole, number>()).error,
    ).toContain("Unknown model");
  });

  test("formats a model spec", () => {
    expect(modelSpec(judgeA as never)).toBe("opencode/deepseek-v4-pro");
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
