import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type AgentDefinition,
  findNearestProjectAgentsDir,
  loadAgentsFromDir,
  mergeAgentDefinitions,
  normalizeAgentName,
  resolveAgent,
} from "../src/agent-definitions.ts";

function builtin(name: string): AgentDefinition {
  return { name, description: "builtin", systemPrompt: "", source: "builtin" };
}

describe("agent definitions", () => {
  test("normalizes whitespace and underscores to hyphens", () => {
    expect(normalizeAgentName("Explore")).toBe("Explore");
    expect(normalizeAgentName("general purpose")).toBe("general-purpose");
    expect(normalizeAgentName(" code_reviewer ")).toBe("code-reviewer");
  });

  test("builtins win over user and project definitions", () => {
    const user = {
      ...builtin("Explore"),
      source: "user" as const,
      description: "user",
    };
    const project = {
      ...builtin("Explore"),
      source: "project" as const,
      description: "project",
    };
    const merged = mergeAgentDefinitions(
      [builtin("Explore")],
      [user],
      [project],
    );
    expect(merged).toHaveLength(1);
    const first = merged[0];
    if (!first) throw new Error("expected a merged agent");
    expect(first.source).toBe("builtin");
  });

  test("user definitions fill gaps and project definitions cannot shadow them", () => {
    const user = { ...builtin("custom"), source: "user" as const };
    const project = {
      ...builtin("custom"),
      source: "project" as const,
      description: "project",
    };
    const merged = mergeAgentDefinitions(
      [builtin("Explore")],
      [user],
      [project],
    );
    expect(merged.find((agent) => agent.name === "custom")?.source).toBe(
      "user",
    );
  });

  test("resolves a plugin-prefixed name by plugin", () => {
    const acme = { ...builtin("reviewer"), plugin: "acme" };
    const globex = { ...builtin("reviewer"), plugin: "globex" };
    expect(resolveAgent([acme, globex], "acme:reviewer")).toBe(acme);
    expect(resolveAgent([acme, globex], "GLOBEX:reviewer")).toBe(globex);
    expect(resolveAgent([acme], "globex:reviewer")).toBeUndefined();
    expect(resolveAgent([acme], "reviewer")).toBe(acme);
    expect(resolveAgent([acme], "acme:missing")).toBeUndefined();
  });

  test("a prefixed name finds its plugin's agent before a same-named user agent", () => {
    const user = { ...builtin("reviewer"), source: "user" as const };
    const acme = { ...builtin("reviewer"), plugin: "acme" };
    expect(resolveAgent([user, acme], "acme:reviewer")).toBe(acme);
    expect(resolveAgent([user, acme], "reviewer")).toBe(user);
  });

  test("a prefix does not hide agents that belong to no plugin", () => {
    const agents = [builtin("Explore")];
    expect(resolveAgent(agents, "acme:Explore")?.name).toBe("Explore");
  });

  test("tags loaded agents with the plugin they came from", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agents-plugin-"));
    writeFileSync(
      join(dir, "reviewer.md"),
      "---\nname: reviewer\ndescription: Reviews\n---\nReview.\n",
    );
    const [agent] = loadAgentsFromDir(dir, "user", "acme");
    expect(agent?.plugin).toBe("acme");
  });

  test("stops project agent discovery at the git root", () => {
    const outer = mkdtempSync(join(tmpdir(), "pi-agents-outer-"));
    const root = join(outer, "repo");
    const nested = join(root, "packages", "app");
    mkdirSync(join(outer, ".pi", "agents"), { recursive: true });
    mkdirSync(nested, { recursive: true });
    writeFileSync(join(root, ".git"), "gitdir: elsewhere\n");
    expect(findNearestProjectAgentsDir(nested)).toBeUndefined();
  });

  test("loads markdown agents and skips malformed files", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-agents-"));
    writeFileSync(
      join(dir, "worker.md"),
      "---\nname: worker\ndescription: Does work\ntools: read, bash\nmodel: sonnet\n---\nYou work.\n",
    );
    writeFileSync(join(dir, "broken.md"), "---\ndescription: [unclosed\n---\n");
    const agents = loadAgentsFromDir(dir, "user");
    expect(agents).toHaveLength(1);
    const agent = agents[0];
    if (!agent) throw new Error("expected a loaded agent");
    expect(agent).toMatchObject({
      name: "worker",
      description: "Does work",
      tools: ["read", "bash"],
      model: "sonnet",
      source: "user",
    });
    expect(agent.systemPrompt).toContain("You work.");
  });
});
