import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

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
    return typeof name === "string" && name.trim() ? name.trim() : undefined;
  } catch {
    return undefined;
  }
}

function isGitRoot(dir: string): boolean {
  try {
    statSync(join(dir, ".git"));
    return true;
  } catch {
    return false;
  }
}

/**
 * Pi has no plugin concept, so a plugin root is inferred from where pi loaded
 * a skill: the nearest ancestor with `.claude-plugin/plugin.json`. This covers
 * `pi install`, `-e` and `--skill` alike, because pi reports each skill's path
 * whatever brought it in. The walk stops at a git root so a skill outside any
 * plugin does not adopt a manifest from a parent repository.
 */
function findPluginRoot(skillFile: string): PluginRoot | undefined {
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
    const root = findPluginRoot(skill.filePath);
    if (root) roots.set(root.dir, root);
  }
  return [...roots.values()];
}
