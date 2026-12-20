export const PLAN_MODE_ENTRY = "plan-mode";

export interface PlanModeState {
  enabled: boolean;
  removedTools: string[];
  plan?: string | undefined;
}

export interface ReconstructedPlanMode {
  found: boolean;
  enabled: boolean;
  removedTools: string[];
  plan?: string | undefined;
}

interface PlanModeEntryLike {
  type?: string | undefined;
  customType?: string | undefined;
  data?: unknown;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function stringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      ),
    ),
  ];
}

export function reconstructPlanMode(
  entries: readonly PlanModeEntryLike[],
): ReconstructedPlanMode {
  let found = false;
  let data: Record<string, unknown> | undefined;
  for (const entry of entries) {
    if (entry.type !== "custom" || entry.customType !== PLAN_MODE_ENTRY)
      continue;
    found = true;
    data = asRecord(entry.data);
  }
  if (!found) return { found: false, enabled: false, removedTools: [] };

  const enabled = data?.enabled === true;
  const removedTools = stringList(data?.removedTools);
  const plan = typeof data?.plan === "string" ? data.plan : undefined;
  return plan === undefined
    ? { found: true, enabled, removedTools }
    : { found: true, enabled, removedTools, plan };
}
