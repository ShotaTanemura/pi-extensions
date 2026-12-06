import { describe, expect, test } from "bun:test";

import { MAX_SKILL_BYTES, parseSkillContent } from "../src/skill-content.ts";

describe("skill content", () => {
  test("parses frontmatter and body", () => {
    const parsed = parseSkillContent(
      "---\ndescription: A skill\n---\n# Body\ntext\n",
    );
    expect(parsed.description).toBe("A skill");
    expect(parsed.body).toContain("# Body");
    expect(parsed.truncated).toBe(false);
  });

  test("does not throw on malformed frontmatter", () => {
    const parsed = parseSkillContent(
      "---\ndescription: [unclosed\n---\nbody text\n",
      "fallback",
    );
    expect(parsed.description).toBe("fallback");
    expect(parsed.body).toContain("body text");
  });

  test("returns unfenced markdown unchanged", () => {
    expect(parseSkillContent("plain body").body).toBe("plain body");
  });

  test("truncates large bodies and reports total bytes", () => {
    const parsed = parseSkillContent("x".repeat(MAX_SKILL_BYTES + 100));
    expect(parsed.truncated).toBe(true);
    expect(parsed.totalBytes).toBeGreaterThan(MAX_SKILL_BYTES);
    expect(parsed.body.length).toBeLessThanOrEqual(MAX_SKILL_BYTES);
  });
});
