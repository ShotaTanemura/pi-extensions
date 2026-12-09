import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import type { SkillEntry } from "./skill-registry.ts";

export interface PluginRoot {
  name: string;
  dir: string;
}

export function isGitRoot(dir: string): boolean {
  try {
    return (
      statSync(join(dir, ".git")).isDirectory() ||
      statSync(join(dir, ".git")).isFile()
    );
  } catch {
    return false;
  }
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
    return typeof name === "string" && name.trim() ? name.trim() : undefined;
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
