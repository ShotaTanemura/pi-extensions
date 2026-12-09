import { homedir } from "node:os";
import { resolve } from "node:path";

import {
  type ExtensionAPI,
  isToolCallEventType,
} from "@earendil-works/pi-coding-agent";

import { rewriteSkillAlias } from "./input-aliases.ts";
import { listSkills } from "./skill-tool.ts";

const LAZY_TOOLS = ["Skill", "AskUserQuestion", "Agent", "TodoWrite"] as const;

function isSkillCommand(pi: ExtensionAPI, text: string): boolean {
  const name = /^\/(skill:[^ ]*)/.exec(text)?.[1];
  return (
    name !== undefined &&
    pi.getCommands().some((c) => c.source === "skill" && c.name === name)
  );
}

export function registerLazyActivation(pi: ExtensionAPI): void {
  let activated = false;

  // Rebuilt from the live set because /tree restores the tool set recorded on
  // the target branch.
  function ensureActive(): void {
    activated = true;
    const active = pi.getActiveTools();
    if (LAZY_TOOLS.every((tool) => active.includes(tool))) return;
    pi.setActiveTools([...new Set([...active, ...LAZY_TOOLS])]);
  }

  function reapply(): void {
    if (activated) ensureActive();
  }

  // A reload or resume builds a new instance while the tools stay active.
  pi.on("session_start", () => {
    activated = LAZY_TOOLS.some((tool) => pi.getActiveTools().includes(tool));
  });
  pi.on("session_tree", reapply);
  pi.on("session_compact", reapply);

  pi.on("input", (event) => {
    if (event.source === "extension") return;
    if (isSkillCommand(pi, rewriteSkillAlias(event.text) ?? event.text))
      ensureActive();
  });

  pi.on("tool_call", (event, ctx) => {
    if (activated || !isToolCallEventType("read", event)) return;
    // Pi's read tool strips a leading @ and expands ~, so match what it opens.
    const path = event.input.path
      .replace(/^@/, "")
      .replace(/^~(?=\/|$)/, homedir());
    if (listSkills(pi).some((s) => s.filePath === resolve(ctx.cwd, path)))
      ensureActive();
  });
}
