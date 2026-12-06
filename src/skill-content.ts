import {
  parseFrontmatter,
  truncateHead,
} from "@earendil-works/pi-coding-agent";

export const MAX_SKILL_BYTES = 64 * 1024;

export interface ParsedSkillContent {
  description?: string | undefined;
  body: string;
  totalBytes: number;
  truncated: boolean;
}

function stripFrontmatterFallback(raw: string): string {
  const match =
    /^---(?:\r\n|\n|\r)([\s\S]*?)(?:\r\n|\n|\r)---(?:\r\n|\n|\r|$)/.exec(raw);
  if (!match) return raw;
  return raw.slice(match[0].length);
}

export function parseSkillContent(
  rawInput: string,
  fallbackDescription?: string,
): ParsedSkillContent {
  const raw = rawInput.replace(/^\uFEFF/, "");
  let description = fallbackDescription;
  let body: string;
  try {
    const parsed = parseFrontmatter<{ description?: string }>(raw);
    description =
      typeof parsed.frontmatter.description === "string"
        ? parsed.frontmatter.description
        : fallbackDescription;
    body = parsed.body;
  } catch {
    body = stripFrontmatterFallback(raw);
  }
  const truncated = truncateHead(body.trim(), { maxBytes: MAX_SKILL_BYTES });
  return {
    description,
    body: truncated.content,
    totalBytes: truncated.totalBytes,
    truncated: truncated.truncated,
  };
}
