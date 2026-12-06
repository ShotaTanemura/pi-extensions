import { statSync } from "node:fs";
import { dirname, join } from "node:path";

export interface SkillEntry {
  name: string;
  description?: string | undefined;
  filePath: string;
  baseDir: string;
  source?: string | undefined;
  scope?: string | undefined;
}

export interface SkillQuery {
  raw: string;
  namespace?: string | undefined;
  name: string;
}

export interface SkillResolution {
  entry?: SkillEntry;
  error?: string;
  candidates?: SkillEntry[];
}

const INVALID_NAME = /[/\\\0]|\.\./;

export function parseSkillQuery(input: string): SkillQuery {
  const raw = input.trim();
  let value = raw;
  if (value.startsWith("/")) value = value.slice(1);
  if (value.startsWith("skill:")) value = value.slice("skill:".length);

  const parts = value.split(":").filter((part) => part.length > 0);
  const name = parts.at(-1) ?? "";
  const namespace = parts.length > 1 ? parts.slice(0, -1).join(":") : undefined;
  return { raw, namespace, name };
}

export function validateSkillQuery(query: SkillQuery): string | undefined {
  if (!query.name) return "Skill name is empty.";
  if (INVALID_NAME.test(query.name))
    return "Skill names may not contain path separators or '..'.";
  if (query.namespace && INVALID_NAME.test(query.namespace)) {
    return "Skill namespaces may not contain path separators or '..'.";
  }
  return undefined;
}

export function resolveSkillEntry(
  entries: SkillEntry[],
  input: string,
): SkillResolution {
  const query = parseSkillQuery(input);
  const invalid = validateSkillQuery(query);
  if (invalid) return { error: invalid };

  const exact = entries.filter((entry) => entry.name === query.name);
  const matches =
    exact.length > 0
      ? exact
      : entries.filter(
          (entry) => entry.name.toLowerCase() === query.name.toLowerCase(),
        );

  if (matches.length === 0) {
    return { error: `Unknown skill: ${query.raw || query.name}.` };
  }

  const [onlyMatch] = matches;
  if (matches.length === 1 && onlyMatch) return { entry: onlyMatch };

  if (query.namespace) {
    const namespace = query.namespace.toLowerCase();
    const preferred = matches.filter((entry) => {
      const source = (entry.source ?? "").toLowerCase();
      const base = entry.baseDir.toLowerCase();
      return source.includes(namespace) || base.includes(namespace);
    });
    const [preferredEntry] = preferred;
    if (preferred.length === 1 && preferredEntry)
      return { entry: preferredEntry };
    if (preferred.length > 1)
      return { error: `Ambiguous skill: ${query.raw}.`, candidates: preferred };
  }

  return { error: `Ambiguous skill: ${query.raw}.`, candidates: matches };
}

export function skillEntryFromCommand(command: {
  name: string;
  description?: string | undefined;
  sourceInfo: {
    path: string;
    source?: string | undefined;
    scope?: string | undefined;
  };
}): SkillEntry {
  const name = command.name.replace(/^skill:/, "");
  const filePath = skillFilePath(command.sourceInfo.path);
  return {
    name,
    description: command.description,
    filePath,
    baseDir: dirname(filePath),
    source: command.sourceInfo.source,
    scope: command.sourceInfo.scope,
  };
}

function skillFilePath(path: string): string {
  if (path.endsWith("SKILL.md")) return path;
  try {
    if (statSync(path).isDirectory()) return join(path, "SKILL.md");
  } catch {
    // A synthetic or stale path is returned as-is; the read will report the real error.
  }
  return path;
}

export function formatSkillNames(entries: SkillEntry[], limit = 80): string {
  const names = [...new Set(entries.map((entry) => entry.name))].sort((a, b) =>
    a.localeCompare(b),
  );
  if (names.length <= limit) return names.join(", ");
  return `${names.slice(0, limit).join(", ")}, ... ${names.length - limit} more`;
}
