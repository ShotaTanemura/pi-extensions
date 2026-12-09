import { describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  formatSkillNames,
  parseSkillQuery,
  resolveSkillEntry,
  skillEntryFromCommand,
  validateSkillQuery,
} from "../src/skill-registry.ts";

const skills = [
  {
    name: "me-mode",
    description: "mode",
    filePath: "/skills/me-mode/SKILL.md",
    baseDir: "/skills/me-mode",
    source: "acme",
  },
  {
    name: "grilling",
    description: "grill",
    filePath: "/skills/grilling/SKILL.md",
    baseDir: "/skills/grilling",
    source: "mattpocock",
  },
];

describe("parseSkillQuery", () => {
  test("parses plain and namespaced names", () => {
    expect(parseSkillQuery("me-mode")).toEqual({
      raw: "me-mode",
      name: "me-mode",
    });
    expect(parseSkillQuery("acme:me-mode")).toEqual({
      raw: "acme:me-mode",
      namespace: "acme",
      name: "me-mode",
    });
    expect(parseSkillQuery("/skill:grilling")).toEqual({
      raw: "/skill:grilling",
      namespace: undefined,
      name: "grilling",
    });
  });

  test("rejects path traversal", () => {
    expect(
      validateSkillQuery(parseSkillQuery("../../etc/passwd")),
    ).toBeDefined();
    expect(validateSkillQuery(parseSkillQuery("a/b"))).toBeDefined();
    expect(validateSkillQuery(parseSkillQuery(""))).toBeDefined();
  });
});

describe("resolveSkillEntry", () => {
  test("resolves exact and namespaced names", () => {
    expect(resolveSkillEntry(skills, "me-mode").entry?.name).toBe("me-mode");
    expect(resolveSkillEntry(skills, "acme:me-mode").entry?.name).toBe(
      "me-mode",
    );
  });

  test("fails closed on ambiguity", () => {
    const meMode = skills[0];
    if (!meMode) throw new Error("missing skill fixture");
    const duplicate = [
      ...skills,
      { ...meMode, baseDir: "/other/me-mode", source: "other" },
    ];
    const result = resolveSkillEntry(duplicate, "me-mode");
    expect(result.entry).toBeUndefined();
    expect(result.error).toContain("Ambiguous");
    expect(result.candidates?.length).toBe(2);
  });

  test("uses namespace to break ambiguity", () => {
    const meMode = skills[0];
    if (!meMode) throw new Error("missing skill fixture");
    const duplicate = [
      ...skills,
      { ...meMode, baseDir: "/other/me-mode", source: "other" },
    ];
    const result = resolveSkillEntry(duplicate, "acme:me-mode");
    expect(result.entry?.source).toBe("acme");
  });

  test("breaks ambiguity by whichever plugin the prefix names", () => {
    const entry = (source: string) => ({
      name: "deploy",
      filePath: `/${source}/deploy/SKILL.md`,
      baseDir: `/${source}/deploy`,
      source,
    });
    const both = [entry("acme"), entry("globex")];
    expect(resolveSkillEntry(both, "globex:deploy").entry?.source).toBe(
      "globex",
    );
    expect(resolveSkillEntry(both, "deploy").error).toContain("Ambiguous");
  });

  test("unknown skill lists nothing but returns an error", () => {
    const result = resolveSkillEntry(skills, "missing");
    expect(result.entry).toBeUndefined();
    expect(result.error).toContain("Unknown skill");
  });
});

describe("skill entries", () => {
  test("builds file and base paths from a command", () => {
    const entry = skillEntryFromCommand({
      name: "skill:me-mode",
      description: "mode",
      sourceInfo: {
        path: "/skills/me-mode/SKILL.md",
        source: "acme",
        scope: "user",
      },
    });
    expect(entry.name).toBe("me-mode");
    expect(entry.filePath).toBe("/skills/me-mode/SKILL.md");
    expect(entry.baseDir).toBe("/skills/me-mode");
  });

  test("keeps a standalone markdown skill path intact", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-skill-"));
    const file = join(dir, "standalone.md");
    writeFileSync(file, "---\nname: standalone\n---\nbody\n");
    const entry = skillEntryFromCommand({
      name: "standalone",
      sourceInfo: { path: file, source: "user", scope: "user" },
    });
    expect(entry.filePath).toBe(file);
    expect(entry.baseDir).toBe(dir);
  });

  test("formats a capped name list", () => {
    expect(formatSkillNames(skills)).toBe("grilling, me-mode");
  });
});
