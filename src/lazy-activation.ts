import { resolve } from "node:path";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import { rewriteSkillAlias } from "./input-aliases.ts";
import { skillEntryFromCommand } from "./skill-registry.ts";

const LAZY_TOOLS = ["Skill", "AskUserQuestion", "Agent", "TodoWrite"] as const;

function skillFiles(pi: ExtensionAPI): string[] {
  return pi
    .getCommands()
    .filter((command) => command.source === "skill")
    .map(
      (command) =>
        skillEntryFromCommand({
          name: command.name,
          sourceInfo: { path: command.sourceInfo.path },
        }).filePath,
    );
}

function isSkillCommand(pi: ExtensionAPI, text: string): boolean {
  const name = /^\s*\/(skill:\S+)/.exec(text)?.[1];
  return (
    name !== undefined &&
    pi.getCommands().some((c) => c.source === "skill" && c.name === name)
  );
}

// Children are launched with --tools and --exclude-tools to fence off these
// tools, and setActiveTools would reopen them.
export function registerLazyActivation(pi: ExtensionAPI): void {
  if (process.env.PI_SUBAGENT === "1") return;

  let activated = false;

  // Idempotent and rebuilt from the live set, because /tree restores the tool
  // set recorded on the target branch.
  function ensureActive(): void {
    activated = true;
    const active = pi.getActiveTools();
    if (LAZY_TOOLS.every((tool) => active.includes(tool))) return;
    pi.setActiveTools([...new Set([...active, ...LAZY_TOOLS])]);
  }

  function reapply(): void {
    if (activated) ensureActive();
  }

  pi.on("session_tree", reapply);
  pi.on("session_compact", reapply);

  pi.on("input", (event) => {
    if (event.source === "extension") return;
    if (isSkillCommand(pi, rewriteSkillAlias(event.text) ?? event.text))
      ensureActive();
  });

  pi.on("tool_call", (event, ctx) => {
    if (event.toolName !== "read" || activated) return;
    const path: unknown = (event.input as { path?: unknown }).path;
    if (typeof path !== "string") return;
    if (skillFiles(pi).includes(resolve(ctx.cwd, path))) ensureActive();
  });
}
