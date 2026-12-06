import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, sep } from "node:path";

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import {
  CONFIG_DIR_NAME,
  getAgentDir,
  parseFrontmatter,
} from "@earendil-works/pi-coding-agent";

import { sanitizeInline } from "./sanitize.ts";

export type AgentSource = "builtin" | "user" | "project";

export interface AgentDefinition {
  name: string;
  description: string;
  tools?: string[] | undefined;
  model?: string | undefined;
  systemPrompt: string;
  source: AgentSource;
  filePath?: string | undefined;
}

const MAX_AGENT_BYTES = 256 * 1024;

const BUILTIN_AGENTS: AgentDefinition[] = [
  {
    name: "Explore",
    description: "Read-only codebase exploration and fact finding.",
    tools: ["read", "grep", "find", "ls"],
    model: "haiku",
    source: "builtin",
    systemPrompt: [
      "You are an exploration subagent.",
      "Find facts in the repository and report them with file paths and line numbers.",
      "Do not modify files. Do not ask the user questions. Return a concise, cited answer.",
    ].join(" "),
  },
  {
    name: "general-purpose",
    description: "General-purpose implementation and investigation subagent.",
    model: "sonnet",
    source: "builtin",
    systemPrompt: [
      "You are a general-purpose subagent.",
      "Complete the task you were given, using the available tools.",
      "Do not ask the user questions. Return a concise report with the evidence you gathered.",
    ].join(" "),
  },
  {
    name: "me-agent",
    description: "me-stack's full agent style for delegated work.",
    model: "sonnet",
    source: "builtin",
    systemPrompt: [
      "You are operating as me-stack's full agent style.",
      "Read the me-mode skill in full with the Skill tool before doing any work, including its inline Principles index.",
      "Then complete the task you were given. Do not ask the user questions.",
    ].join(" "),
  },
  {
    name: "comment-sicko",
    description: "Skeptical code review subagent for comments and diffs.",
    tools: ["read", "grep", "find", "ls"],
    model: "opus",
    source: "builtin",
    systemPrompt: [
      "You are a skeptical code reviewer.",
      "Review the requested scope and report only defects that matter, with file paths and line numbers.",
      "Do not modify files. Do not ask the user questions.",
    ].join(" "),
  },
];

export function normalizeAgentName(name: string): string {
  return name
    .trim()
    .replace(/^me-stack[:/]/, "")
    .replace(/[\s_]+/g, "-");
}

function parseToolList(value: unknown): string[] | undefined {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(",")
      : [];
  const tools = raw
    .filter((tool): tool is string => typeof tool === "string")
    .map((tool) => tool.trim())
    .filter(Boolean);
  return tools.length > 0 ? tools : undefined;
}

export function loadAgentsFromDir(
  dir: string,
  source: "user" | "project",
): AgentDefinition[] {
  const agents: AgentDefinition[] = [];
  let entries;
  let realDir: string;
  try {
    realDir = realpathSync(dir);
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return agents;
  }

  for (const entry of entries) {
    if (agents.length >= 200) break;
    if (!entry.name.endsWith(".md")) continue;
    if (!entry.isFile() && !entry.isSymbolicLink()) continue;
    const filePath = join(dir, entry.name);
    let raw: string;
    try {
      const realPath = realpathSync(filePath);
      if (!realPath.startsWith(realDir + sep)) continue;
      const stat = statSync(realPath);
      if (!stat.isFile() || stat.size > MAX_AGENT_BYTES) continue;
      raw = readFileSync(realPath, "utf8");
    } catch {
      continue;
    }
    let frontmatter: Record<string, unknown>;
    let body: string;
    try {
      const parsed = parseFrontmatter<Record<string, unknown>>(raw);
      frontmatter = parsed.frontmatter;
      body = parsed.body;
    } catch {
      continue;
    }
    if (
      typeof frontmatter.name !== "string" ||
      typeof frontmatter.description !== "string"
    )
      continue;
    const name = normalizeAgentName(sanitizeInline(frontmatter.name, 100));
    const description = sanitizeInline(frontmatter.description, 500);
    if (!name || !description) continue;
    agents.push({
      name,
      description,
      tools: parseToolList(frontmatter.tools),
      model:
        typeof frontmatter.model === "string" ? frontmatter.model : undefined,
      systemPrompt: body.trim(),
      source,
      filePath,
    });
  }
  return agents;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isGitRoot(dir: string): boolean {
  try {
    return (
      statSync(join(dir, ".git")).isDirectory() ||
      statSync(join(dir, ".git")).isFile()
    );
  } catch {
    return false;
  }
}

export function findNearestProjectAgentsDir(cwd: string): string | undefined {
  let current = cwd;
  while (true) {
    const candidate = join(current, CONFIG_DIR_NAME, "agents");
    if (isDirectory(candidate)) return candidate;
    if (isGitRoot(current)) return undefined;
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

export function mergeAgentDefinitions(
  builtins: AgentDefinition[],
  userAgents: AgentDefinition[],
  projectAgents: AgentDefinition[],
): AgentDefinition[] {
  const merged = new Map<string, AgentDefinition>();
  for (const agent of builtins) merged.set(agent.name.toLowerCase(), agent);
  for (const agent of userAgents) {
    const key = agent.name.toLowerCase();
    if (!merged.has(key)) merged.set(key, agent);
  }
  for (const agent of projectAgents) {
    const key = agent.name.toLowerCase();
    if (!merged.has(key)) merged.set(key, agent);
  }
  return [...merged.values()];
}

export function discoverAgents(
  cwd: string,
  projectTrusted: boolean,
): AgentDefinition[] {
  const userAgents = loadAgentsFromDir(join(getAgentDir(), "agents"), "user");
  const projectDir = findNearestProjectAgentsDir(cwd);
  const projectAgents =
    projectTrusted && projectDir
      ? loadAgentsFromDir(projectDir, "project")
      : [];
  return mergeAgentDefinitions(BUILTIN_AGENTS, userAgents, projectAgents);
}

export function resolveAgent(
  agents: AgentDefinition[],
  name: string,
): AgentDefinition | undefined {
  const normalized = normalizeAgentName(name).toLowerCase();
  return agents.find((agent) => agent.name.toLowerCase() === normalized);
}

export function agentNames(agents: AgentDefinition[]): string {
  return agents.map((agent) => agent.name).join(", ");
}

export function contextForAgents(ctx: ExtensionContext): AgentDefinition[] {
  return discoverAgents(ctx.cwd, ctx.isProjectTrusted());
}
