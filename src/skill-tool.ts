import { closeSync, fstatSync, openSync, readSync } from "node:fs";

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { sanitizeInline, sanitizeMultiline } from "./sanitize.ts";
import { MAX_SKILL_BYTES, parseSkillContent } from "./skill-content.ts";
import {
  formatSkillNames,
  resolveSkillEntry,
  type SkillEntry,
  skillEntryFromCommand,
} from "./skill-registry.ts";

interface SkillDetails {
  name: string;
  description?: string | undefined;
  baseDir: string;
  filePath: string;
  lines: number;
  bytes: number;
  truncated: boolean;
}

const SkillParams = Type.Object({
  skill: Type.String({
    maxLength: 1000,
    description: "Skill name to load, for example grilling or plugin:grilling.",
  }),
  args: Type.Optional(
    Type.String({
      maxLength: 10_000,
      description: "Arguments for the skill, appended after its instructions.",
    }),
  ),
});

function readBounded(
  path: string,
  maxBytes: number,
): { raw: string; truncated: boolean } {
  const fd = openSync(path, "r");
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error("not a regular file");
    const length = Math.min(stat.size, maxBytes + 1);
    const buffer = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const read = readSync(fd, buffer, offset, length - offset, offset);
      if (read <= 0) break;
      offset += read;
    }
    return {
      raw: buffer.subarray(0, offset).toString("utf8"),
      truncated: stat.size > maxBytes,
    };
  } finally {
    closeSync(fd);
  }
}

export function listSkills(pi: ExtensionAPI): SkillEntry[] {
  return pi
    .getCommands()
    .filter((command) => command.source === "skill")
    .map((command) =>
      skillEntryFromCommand({
        name: command.name,
        description: command.description,
        sourceInfo: {
          path: command.sourceInfo.path,
          source: command.sourceInfo.source,
          scope: command.sourceInfo.scope,
        },
      }),
    );
}

function isHiddenFromModel(entry: SkillEntry): boolean {
  try {
    const { raw } = readBounded(entry.filePath, MAX_SKILL_BYTES);
    return parseSkillContent(raw).disableModelInvocation;
  } catch {
    return false;
  }
}

export function registerSkillTool(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "Skill",
    defaultActive: false,
    label: "Skill",
    description:
      "Load a named skill's SKILL.md instructions. Use this when a workflow asks you to call the Skill tool for a skill such as grilling or plugin:grilling.",
    promptSnippet:
      "Load a named skill's SKILL.md before following its instructions",
    promptGuidelines: [
      "Use Skill when a workflow tells you to load a skill by name, including namespaced names like plugin:grilling.",
      "After Skill loads a skill, read any relative files it names from the returned base directory.",
      "Pass args when the skill takes input. They are appended after the skill's instructions.",
    ],
    parameters: SkillParams,
    executionMode: "sequential",

    async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
      if (signal?.aborted) {
        return {
          content: [{ type: "text", text: "Skill loading was cancelled." }],
          details: undefined,
          isError: true,
        };
      }

      const entries = listSkills(pi);
      const resolution = resolveSkillEntry(entries, params.skill);
      if (!resolution.entry) {
        const modelCandidates = resolution.candidates?.filter(
          (entry) => !isHiddenFromModel(entry),
        );
        const candidates = modelCandidates?.length
          ? `\nCandidates: ${modelCandidates
              .slice(0, 10)
              .map(
                (entry) =>
                  `${sanitizeInline(entry.name, 200)} (${sanitizeInline(entry.baseDir, 500)})`,
              )
              .join(", ")}`
          : "";
        const visible = entries.filter((entry) => !isHiddenFromModel(entry));
        const available =
          visible.length > 0
            ? `\nAvailable skills: ${sanitizeInline(formatSkillNames(visible), 4000)}`
            : "";
        return {
          content: [
            {
              type: "text",
              text: `${sanitizeInline(resolution.error ?? "Unknown skill.", 2000)}${candidates}${available}`,
            },
          ],
          details: undefined,
          isError: true,
        };
      }

      const entry = resolution.entry;
      if (signal?.aborted) {
        return {
          content: [{ type: "text", text: "Skill loading was cancelled." }],
          details: undefined,
          isError: true,
        };
      }
      let bounded: { raw: string; truncated: boolean };
      try {
        bounded = readBounded(entry.filePath, MAX_SKILL_BYTES);
      } catch (error) {
        return {
          content: [
            {
              type: "text",
              text: `Could not read ${sanitizeInline(entry.filePath, 1000)}: ${sanitizeInline(error instanceof Error ? error.message : String(error), 2000)}`,
            },
          ],
          details: undefined,
          isError: true,
        };
      }

      const parsedContent = parseSkillContent(bounded.raw, entry.description);
      if (parsedContent.disableModelInvocation) {
        const name = sanitizeInline(entry.name, 200);
        return {
          content: [
            {
              type: "text",
              text: `Skill ${name} can only be started by the user with /skill:${name}.`,
            },
          ],
          details: undefined,
          isError: true,
        };
      }
      const args = params.args?.trim();
      const content = args
        ? `${parsedContent.body}\n\n${args}`
        : parsedContent.body;
      const bytes = parsedContent.totalBytes;
      const truncated = parsedContent.truncated || bounded.truncated;
      const description = parsedContent.description
        ? sanitizeInline(parsedContent.description, 2000)
        : undefined;
      const lines = content.split("\n").length;

      const details: SkillDetails = {
        name: entry.name,
        description,
        baseDir: entry.baseDir,
        filePath: entry.filePath,
        lines,
        bytes,
        truncated,
      };

      return {
        content: [
          {
            type: "text",
            text: [
              `Skill: ${sanitizeInline(entry.name, 200)}`,
              `Base directory: ${sanitizeInline(entry.baseDir, 1000)}`,
              description ? `Description: ${description}` : undefined,
              "---",
              content,
            ]
              .filter((line): line is string => line !== undefined)
              .join("\n"),
          },
        ],
        details,
      };
    },

    renderCall(args, theme) {
      return new Text(
        theme.fg("toolTitle", theme.bold("Skill ")) +
          theme.fg("accent", sanitizeInline(args.skill, 200)),
        0,
        0,
      );
    },

    renderResult(result, { expanded }, theme) {
      const details = result.details as SkillDetails | undefined;
      if (!details) {
        const text = result.content[0];
        return new Text(
          text?.type === "text"
            ? theme.fg("error", sanitizeMultiline(text.text, 4000))
            : "",
          0,
          0,
        );
      }
      if (expanded) {
        const text = result.content[0];
        return new Text(
          text?.type === "text" ? sanitizeMultiline(text.text, 128 * 1024) : "",
          0,
          0,
        );
      }
      const suffix = details.description
        ? theme.fg("muted", ` · ${sanitizeInline(details.description, 2000)}`)
        : "";
      const truncated = details.truncated
        ? theme.fg("warning", " · truncated")
        : "";
      return new Text(
        theme.fg("success", "✓ Loaded ") +
          theme.fg("accent", sanitizeInline(details.name, 200)) +
          theme.fg("dim", ` · ${details.lines} lines`) +
          suffix +
          truncated,
        0,
        0,
      );
    },
  });
}
