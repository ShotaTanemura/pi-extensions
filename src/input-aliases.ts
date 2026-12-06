const SKILL_COMMANDS = new Set([
  "me-mode",
  "me-help",
  "me-feedback",
  "me-grill",
  "me-grill-with-docs",
  "how",
  "why",
  "architect",
  "arena",
  "interrogate",
  "swarm",
  "tdd",
  "unslop",
  "teach",
  "reflect",
  "recall",
  "figure-it-out",
  "technical-writing",
  "no-comments",
  "domain-modeling",
  "bro",
  "correct",
  "blast-radius",
  "create-verification-skill",
  "maintain-verification-skill",
  "show-me-your-work",
  "benchmark-checklist",
  "typescript-best-practices",
]);

export function rewriteSkillAlias(text: string): string | undefined {
  const match = /^(\s*)(\/[a-z0-9-]+)(?:\s+([\s\S]*))?$/i.exec(text);
  if (!match) return undefined;
  const [, , rawCommand, rest] = match;
  if (!rawCommand) return undefined;
  const command = rawCommand.slice(1).toLowerCase();
  if (!SKILL_COMMANDS.has(command)) return undefined;
  const suffix = rest && rest.trim().length > 0 ? ` ${rest.trimStart()}` : "";
  return `/skill:${command}${suffix}`;
}
