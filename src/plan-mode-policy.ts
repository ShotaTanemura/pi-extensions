export const PLAN_MODE_TOOL = "ExitPlanMode";

export const PLAN_CHILD_TOOLS: string[] = ["read", "grep", "find", "ls"];

export const PLAN_MODE_CHILD_PROMPT =
  "Plan mode is active, so this child agent is read-only. Inspect the repository and report findings or a plan without modifying files or running state-changing commands.";

export interface PlanToolInfo {
  name: string;
  annotations?:
    | {
        readOnlyHint?: boolean | undefined;
        openWorldHint?: boolean | undefined;
      }
    | undefined;
  sourceInfo?: { source?: string | undefined } | undefined;
}

export interface PlanFenceInput {
  activeTools: readonly string[];
  tools: readonly PlanToolInfo[];
  removedTools?: readonly string[] | undefined;
}

export interface PlanFenceResult {
  activeTools: string[];
  removedTools: string[];
}

const ALLOWED_COMPAT = new Set([
  "Agent",
  "AskUserQuestion",
  "Skill",
  "TodoWrite",
  "WebSearch",
  "WebFetch",
]);

const BUILTIN_NAMES = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "bash",
  "powershell",
  "edit",
  "write",
]);

function isBuiltin(tool: PlanToolInfo): boolean {
  return tool.sourceInfo?.source === "builtin";
}

export function isToolAllowedInPlanMode(tool: PlanToolInfo): boolean {
  const { name } = tool;
  if (BUILTIN_NAMES.has(name)) {
    if (!isBuiltin(tool)) return false;
    if (name === "powershell" || name === "edit" || name === "write")
      return false;
    return true;
  }
  if (name === PLAN_MODE_TOOL) return true;
  if (name === "SendMessage") return false;
  if (ALLOWED_COMPAT.has(name)) return true;
  return (
    tool.annotations?.readOnlyHint === true &&
    tool.annotations.openWorldHint !== true
  );
}

function isToolVisibleInPlanMode(tool: PlanToolInfo): boolean {
  if (isBuiltin(tool) && tool.name === "powershell") return true;
  return isToolAllowedInPlanMode(tool);
}

function isPlanFenceInput(
  value: PlanFenceInput | readonly string[],
): value is PlanFenceInput {
  return !Array.isArray(value);
}

export function applyPlanFence(input: PlanFenceInput): PlanFenceResult;
export function applyPlanFence(
  activeTools: readonly string[],
  tools: readonly PlanToolInfo[],
  removedTools?: readonly string[],
): PlanFenceResult;
export function applyPlanFence(
  inputOrActive: PlanFenceInput | readonly string[],
  toolsArg?: readonly PlanToolInfo[],
  removedArg?: readonly string[],
): PlanFenceResult {
  const input = isPlanFenceInput(inputOrActive)
    ? inputOrActive
    : {
        activeTools: inputOrActive,
        tools: toolsArg ?? [],
        removedTools: removedArg ?? [],
      };
  const byName = new Map(input.tools.map((tool) => [tool.name, tool]));
  const removed = new Set(input.removedTools ?? []);
  const activeTools: string[] = [];
  for (const name of input.activeTools) {
    if (name === PLAN_MODE_TOOL) continue;
    const tool = byName.get(name) ?? { name };
    if (isToolVisibleInPlanMode(tool)) activeTools.push(name);
    else removed.add(name);
  }
  activeTools.push(PLAN_MODE_TOOL);
  return { activeTools, removedTools: [...removed] };
}

type RestoreInput =
  | readonly string[]
  | {
      activeTools: readonly string[];
      removedTools?: readonly string[] | undefined;
    };

function isRestoreInput(value: RestoreInput): value is {
  activeTools: readonly string[];
  removedTools?: readonly string[] | undefined;
} {
  return !Array.isArray(value);
}

export function restoreAfterPlanFence(input: {
  activeTools: readonly string[];
  removedTools?: readonly string[] | undefined;
}): string[];
export function restoreAfterPlanFence(
  activeTools: readonly string[],
  removedTools: readonly string[],
): string[];
export function restoreAfterPlanFence(
  activeOrInput: RestoreInput,
  removedArg?: readonly string[],
): string[] {
  const activeTools = isRestoreInput(activeOrInput)
    ? activeOrInput.activeTools
    : activeOrInput;
  const removedTools = isRestoreInput(activeOrInput)
    ? (activeOrInput.removedTools ?? [])
    : (removedArg ?? []);
  const next = activeTools.filter((name) => name !== PLAN_MODE_TOOL);
  for (const name of removedTools) {
    if (name !== PLAN_MODE_TOOL && !next.includes(name)) next.push(name);
  }
  return next;
}
