type MechanicStatus = "full" | "partial" | "missing";

interface Mechanic {
  name: string;
  status: MechanicStatus;
  note?: string;
}

export const MECHANICS = [
  { name: "Agent subagent_type", status: "full" },
  {
    name: "Agent model",
    status: "partial",
    note: "opus, sonnet and haiku map to one configured model each; other values must be provider/model ids",
  },
  { name: "Agent run_in_background", status: "full" },
  { name: "Agent isolation worktree", status: "full" },
  { name: "Agent resume and SendMessage", status: "missing" },
  {
    name: "nested agents",
    status: "missing",
    note: "child processes run without the Agent tool",
  },
  {
    name: "plugin agents discovery",
    status: "missing",
    note: "only ~/.pi/agent/agents and the trusted project's .pi/agents are scanned",
  },
  {
    name: "AskUserQuestion",
    status: "partial",
    note: "returns an error in headless mode",
  },
  { name: "TodoWrite", status: "full" },
  {
    name: "Skill tool",
    status: "partial",
    note: "loads SKILL.md and resolves plugin:name, but takes no arguments",
  },
  { name: "disable-model-invocation", status: "missing" },
  { name: "argument-hint", status: "missing" },
  { name: "$ARGUMENTS", status: "missing" },
  { name: "plan mode", status: "missing" },
  {
    name: "model roles",
    status: "partial",
    note: "three fixed roles, one model each, no vendor lists or rotation",
  },
  { name: "hooks", status: "missing" },
  { name: "CLAUDE_PLUGIN_ROOT", status: "missing" },
  { name: "CLAUDE_PLUGIN_OPTION", status: "missing" },
  { name: "transcripts", status: "missing" },
  { name: "Monitor", status: "missing" },
  { name: "ScheduleWakeup", status: "missing" },
  { name: "background Bash notifications", status: "missing" },
] as const satisfies readonly Mechanic[];
