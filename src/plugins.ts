import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { isGitRoot } from "./agent-definitions.ts";
import type { SkillEntry } from "./skill-registry.ts";

export interface PluginRoot {
  name: string;
  dir: string;
}

function readPluginName(dir: string): string | undefined {
  try {
    const manifest: unknown = JSON.parse(
      readFileSync(join(dir, ".claude-plugin", "plugin.json"), "utf8"),
    );
    const name =
      typeof manifest === "object" && manifest !== null && "name" in manifest
        ? manifest.name
        : undefined;
    // resolveAgent splits a reference at its last colon, so such a name could never match.
    return typeof name === "string" && name.trim() && !name.includes(":")
      ? name.trim()
      : undefined;
  } catch {
    return undefined;
  }
}

function findPluginRootWithinRepo(skillFile: string): PluginRoot | undefined {
  let dir = dirname(skillFile);
  for (;;) {
    const name = readPluginName(dir);
    if (name) return { name, dir };
    const parent = dirname(dir);
    if (isGitRoot(dir) || parent === dir) return undefined;
    dir = parent;
  }
}

export function pluginRootsOf(skills: SkillEntry[]): PluginRoot[] {
  const roots = new Map<string, PluginRoot>();
  for (const skill of skills) {
    const root = findPluginRootWithinRepo(skill.filePath);
    if (root) roots.set(root.dir, root);
  }
  return [...roots.values()];
}
