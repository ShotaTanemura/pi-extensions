import type { ToolInfo } from "@earendil-works/pi-coding-agent";

export const EXIT_PLAN_MODE_TOOL = "ExitPlanMode";
export const PLAN_MODE_ENTRY = "plan-mode";
export const PLAN_CONTEXT_ENTRY = "plan-mode-context";
export const PLAN_OFF_ENTRY = "plan-mode-off";

const PLAN_MODE_SAFE_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "bash",
  "Skill",
  "AskUserQuestion",
  "TodoWrite",
  "Agent",
]);

const PLAN_MODE_UNSAFE_TOOLS = new Set(["codemode", "tool_search"]);

// Plan mode can hand work to a subagent, but the child process does not load
// this extension. Keep the child to tools that cannot change the repository.
const PLAN_MODE_CHILD_TOOLS = new Set(["read", "grep", "find", "ls", "Skill"]);

interface SessionEntryLike {
  type: string;
  customType?: string;
  data?: unknown;
}

export interface PlanModeSnapshot {
  storedActive: boolean | undefined;
  previousTools: string[] | undefined;
  contextSent: boolean;
  hasAnyContext: boolean;
  offSent: boolean;
}

let planModeActive = false;

export function isPlanModeActive(): boolean {
  return planModeActive;
}

export function setPlanModeActive(active: boolean): void {
  planModeActive = active;
}

let countLiveBackgroundAgents = (): number => 0;

export function setBackgroundAgentCounter(counter: () => number): void {
  countLiveBackgroundAgents = counter;
}

export function unrestrictedBackgroundAgents(): number {
  return countLiveBackgroundAgents();
}

function uniqueToolNames(names: string[]): string[] {
  return [...new Set(names)];
}

function parseToolList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const tools = value
    .filter(
      (item): item is string => typeof item === "string" && item.length > 0,
    )
    .slice(0, 200);
  return tools.length > 0 || value.length === 0
    ? uniqueToolNames(tools)
    : undefined;
}

export function isPlanModeToolAllowed(
  name: string,
  tool: ToolInfo | undefined,
): boolean {
  if (name === EXIT_PLAN_MODE_TOOL) return true;
  if (PLAN_MODE_UNSAFE_TOOLS.has(name)) return false;
  if (PLAN_MODE_SAFE_TOOLS.has(name)) return true;
  if (!tool) return false;
  if (tool.reachesTools) return false;
  return tool.annotations?.readOnlyHint === true;
}

export function planModeTools(
  active: string[],
  allTools: ToolInfo[],
): string[] {
  const byName = new Map(allTools.map((tool) => [tool.name, tool]));
  return uniqueToolNames([
    ...active.filter((name) => isPlanModeToolAllowed(name, byName.get(name))),
    EXIT_PLAN_MODE_TOOL,
  ]);
}

export function normalModeTools(active: string[]): string[] {
  return uniqueToolNames(active.filter((name) => name !== EXIT_PLAN_MODE_TOOL));
}

export function planModeChildTools(tools: string[]): string[] {
  return uniqueToolNames(
    tools.filter((name) => PLAN_MODE_CHILD_TOOLS.has(name)),
  );
}

export function isPlanModeChildToolSet(tools: string[] | undefined): boolean {
  return (
    tools !== undefined &&
    tools.every((name) => PLAN_MODE_CHILD_TOOLS.has(name))
  );
}

function isContextEntry(entry: SessionEntryLike): boolean {
  return (
    entry.type === "custom_message" && entry.customType === PLAN_CONTEXT_ENTRY
  );
}

function isOffEntry(entry: SessionEntryLike): boolean {
  return entry.type === "custom_message" && entry.customType === PLAN_OFF_ENTRY;
}

export function readPlanMode(entries: SessionEntryLike[]): PlanModeSnapshot {
  let lastState = -1;
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.type === "custom" && entry.customType === PLAN_MODE_ENTRY) {
      lastState = index;
      break;
    }
  }

  const stateData =
    lastState >= 0
      ? (entries[lastState]?.data as
          { active?: unknown; previousTools?: unknown } | undefined)
      : undefined;
  const storedActive =
    typeof stateData?.active === "boolean" ? stateData.active : undefined;
  const previousTools = parseToolList(stateData?.previousTools);
  const hasAnyContext = entries.some(isContextEntry);
  const afterState = lastState >= 0 ? entries.slice(lastState + 1) : entries;
  const contextSent = storedActive === true && afterState.some(isContextEntry);
  const offSent = afterState.some(isOffEntry);

  return {
    storedActive,
    previousTools,
    contextSent,
    hasAnyContext,
    offSent,
  };
}

export function needsPlanOffMessage(snapshot: PlanModeSnapshot): boolean {
  if (!snapshot.hasAnyContext) return false;
  if (snapshot.storedActive === true) return false;
  return !snapshot.offSent;
}
