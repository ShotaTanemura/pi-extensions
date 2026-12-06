import { describe, expect, test } from "bun:test";

import {
  sanitizeInline,
  sanitizeMultiline,
  sliceCodePoints,
} from "../src/sanitize.ts";

describe("sanitize", () => {
  test("strips terminal escapes, control characters, and bidi controls", () => {
    const value = sanitizeInline("\x1b[31mred\x07\u202Eevil\u2066", 100);
    expect(value).not.toContain("\x1b");
    expect(value).not.toContain("\x07");
    expect(value).not.toContain("\u202E");
    expect(value).not.toContain("\u2066");
    expect(value).toContain("red");
    expect(value).toContain("evil");
  });

  test("keeps newlines in multiline values but removes other controls", () => {
    const value = sanitizeMultiline("line one\nline two\x1b[0m\x07", 100);
    expect(value).toContain("\n");
    expect(value).not.toContain("\x1b");
    expect(value).not.toContain("\x07");
  });

  test("slices by code point rather than UTF-16 unit", () => {
    expect(sliceCodePoints("😀😀", 1)).toBe("😀");
    expect(sliceCodePoints("abc", 2)).toBe("ab");
  });
});
