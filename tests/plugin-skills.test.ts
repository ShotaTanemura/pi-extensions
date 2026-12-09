import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import claudeCompat from "../index.ts";
import { contextForAgents, resolveAgent } from "../src/agent-definitions.ts";
import { pluginRootsOf } from "../src/plugins.ts";
import { skillEntryFromCommand } from "../src/skill-registry.ts";
import { registerSkillTool } from "../src/skill-tool.ts";

const root = mkdtempSync(join(tmpdir(), "acme-plugin-"));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function write(path: string, content: string): string {
  const full = join(root, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, content);
  return full;
}

write(".claude-plugin/plugin.json", JSON.stringify({ name: "acme" }));
write(
  "agents/helper.md",
  "---\nname: helper\ndescription: Helps\ntools: Read, Grep\nmodel: sonnet\n---\nBe helpful.\n",
);
const openSkill = write(
  "skills/open/SKILL.md",
  "---\nname: open\ndescription: Open skill\nargument-hint: <topic>\n---\nOpen body.\n",
);
const secretSkill = write(
  "skills/secret/SKILL.md",
  "---\nname: secret\ndescription: Secret skill\ndisable-model-invocation: true\n---\nSecret body.\n",
);

const commands = [openSkill, secretSkill].map((path, index) => ({
  name: `skill:${index === 0 ? "open" : "secret"}`,
  source: "skill",
  description: "d",
  sourceInfo: { path, source: "local", scope: "user" },
}));

function loadSkillTool() {
  let tool:
    | {
        execute: (
          id: string,
          params: { skill: string; args?: string },
        ) => Promise<{
          content: { type: string; text: string }[];
          isError?: boolean;
        }>;
      }
    | undefined;
  registerSkillTool({
    registerTool: (registered: unknown) => {
      tool = registered as typeof tool;
    },
    getCommands: () => commands,
  } as never);
  if (!tool) throw new Error("Skill tool was not registered");
  const { execute } = tool;
  return (params: { skill: string; args?: string }) => execute("id", params);
}

describe("plugin agents", () => {
  const entries = commands.map((command) => skillEntryFromCommand(command));
  const ctx = { cwd: root, isProjectTrusted: () => false } as never;

  test("finds the plugin by walking up from its skills", () => {
    expect(pluginRootsOf(entries)).toEqual([{ name: "acme", dir: root }]);
  });

  test("loads agents/*.md under the manifest name, with unprefixed lookup intact", () => {
    const agents = contextForAgents(ctx, pluginRootsOf(entries));
    const prefixed = resolveAgent(agents, "acme:helper");
    expect(prefixed).toMatchObject({
      name: "helper",
      plugin: "acme",
      tools: ["Read", "Grep"],
      model: "sonnet",
      systemPrompt: "Be helpful.",
    });
    expect(resolveAgent(agents, "helper")).toBe(prefixed);
    expect(resolveAgent(agents, "globex:helper")).toBeUndefined();
    expect(resolveAgent(agents, "Explore")?.source).toBe("builtin");
  });

  test("a skill outside any plugin adds none", () => {
    const loose = mkdtempSync(join(tmpdir(), "loose-"));
    try {
      expect(
        pluginRootsOf([
          {
            name: "x",
            filePath: join(loose, "x/SKILL.md"),
            baseDir: join(loose, "x"),
          },
        ]),
      ).toEqual([]);
    } finally {
      rmSync(loose, { recursive: true, force: true });
    }
  });

  test("a manifest name containing a colon is ignored", () => {
    const odd = mkdtempSync(join(tmpdir(), "odd-"));
    try {
      mkdirSync(join(odd, ".claude-plugin"));
      writeFileSync(
        join(odd, ".claude-plugin", "plugin.json"),
        JSON.stringify({ name: "org:tools" }),
      );
      expect(
        pluginRootsOf([
          {
            name: "x",
            filePath: join(odd, "skills/x/SKILL.md"),
            baseDir: join(odd, "skills/x"),
          },
        ]),
      ).toEqual([]);
    } finally {
      rmSync(odd, { recursive: true, force: true });
    }
  });
});

describe("Skill tool flags", () => {
  test("loads an ordinary skill and appends args after the body", async () => {
    const result = await loadSkillTool()({ skill: "open", args: "  topic x " });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toEndWith("Open body.\n\ntopic x");
  });

  test("accepts argument-hint without error", async () => {
    const result = await loadSkillTool()({ skill: "open" });
    expect(result.content[0]?.text).toEndWith("Open body.");
  });

  test("refuses disable-model-invocation and points at the slash command", async () => {
    const result = await loadSkillTool()({ skill: "secret" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "Skill secret can only be started by the user with /skill:secret.",
    );
  });

  test("leaves a refused skill out of the available list", async () => {
    const result = await loadSkillTool()({ skill: "missing" });
    expect(result.content[0]?.text).toEndWith("Available skills: open");
  });

  test("/skill:name for that skill still activates the tools", async () => {
    let active = ["read"];
    const handlers = new Map<string, ((event: unknown) => unknown)[]>();
    claudeCompat({
      registerTool() {},
      registerCommand() {},
      getActiveTools: () => active,
      setActiveTools: (names: string[]) => {
        active = names;
      },
      getCommands: () => commands,
      on: (name: string, handler: (event: unknown) => unknown) => {
        handlers.set(name, [...(handlers.get(name) ?? []), handler]);
      },
    } as never);
    for (const handler of handlers.get("input") ?? [])
      await handler({ text: "/skill:secret now", source: "interactive" });
    expect(active).toContain("Skill");
  });
});
