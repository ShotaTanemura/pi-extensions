const SKILL_ALIASES: Record<string, string> = {
  "/me-grill": "me-grill",
  "/me-grill-with-docs": "me-grill-with-docs",
};

export function rewriteSkillAlias(text: string): string | undefined {
  const match = /^(\s*)(\/[a-z0-9-]+)(?:\s+([\s\S]*))?$/i.exec(text);
  if (!match) return undefined;
  const [, , command, rest] = match;
  const skill = SKILL_ALIASES[command.toLowerCase()];
  if (!skill) return undefined;
  const suffix = rest && rest.trim().length > 0 ? ` ${rest.trimStart()}` : "";
  return `/skill:${skill}${suffix}`;
}
