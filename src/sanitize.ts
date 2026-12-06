import {
  replaceControlCharacters,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";

const BIDI_CONTROLS =
  /[\u061C\u200B\u200E\u200F\u202A-\u202E\u2066-\u206F\uFEFF\u2028\u2029]/g;
const MULTILINE_CONTROLS =
  // Matching control characters is the point of this pattern.
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  return "";
}

export function sliceCodePoints(text: string, max: number): string {
  if (max <= 0) return "";
  if (text.length <= max) return text;
  return Array.from(text).slice(0, max).join("");
}

export function sanitizeInline(value: unknown, max = 2000): string {
  const text = toText(value);
  const clean = replaceControlCharacters(stripTerminalSequences(text)).replace(
    BIDI_CONTROLS,
    "",
  );
  return sliceCodePoints(clean.trim(), max);
}

export function sanitizeMultiline(value: unknown, max = 4000): string {
  const text = toText(value);
  const clean = stripTerminalSequences(text)
    .replace(BIDI_CONTROLS, "")
    .replace(MULTILINE_CONTROLS, " ");
  return sliceCodePoints(clean, max);
}
