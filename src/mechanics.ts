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
    status: "full",
    note: "judge, worker and scout (aliases opus, sonnet, haiku) pick from a configured model list; other values must be provider/model ids",
  },
  { name: "Agent run_in_background", status: "full" },
  { name: "Agent isolation worktree", status: "full" },
  {
    name: "Agent resume and SendMessage",
    status: "partial",
    note: "every Agent result and /agents show an id, and SendMessage resumes a finished agent on its pi session, definition and model; a message to a running agent returns an error because the child runs in print mode with stdin closed, so steering would need a move to pi RPC mode",
  },
  {
    name: "nested agents",
    status: "missing",
    note: "child processes run without the Agent and SendMessage tools",
  },
  {
    name: "plugin agents discovery",
    status: "partial",
    note: "loads agents/*.md of each plugin that owns a loaded skill; a plugin with no skills is not found",
  },
  {
    name: "AskUserQuestion",
    status: "partial",
    note: "returns an error in headless mode",
  },
  { name: "TodoWrite", status: "full" },
  {
    name: "WebSearch",
    status: "partial",
    note: "searches a local SearXNG instance configured by searxng.url in claude-compat.json and supports only query and limit",
  },
  {
    name: "WebFetch",
    status: "partial",
    note: "fetches only public http(s) URLs with a browser-like user agent and returns readable text with 50,000-character paging; no model extraction, cache, or robots.txt handling",
  },
  {
    name: "Skill tool",
    status: "partial",
    note: "loads SKILL.md, resolves plugin:name, and appends args after the body without substituting $ARGUMENTS",
  },
  {
    name: "disable-model-invocation",
    status: "full",
    note: "pi omits the skill from the system prompt; the Skill tool refuses it, and /skill:name still runs it",
  },
  {
    name: "argument-hint",
    status: "partial",
    note: "accepted and ignored; pi's command list has no hint field for skills",
  },
  { name: "$ARGUMENTS", status: "missing" },
  {
    name: "plan mode",
    status: "partial",
    note: "uses /plan, Ctrl+Alt+P, and --plan instead of Shift+Tab; approval runs in the interactive TUI or an RPC client that handles extension UI dialogs and passes --rpc-dialogs; plans persist only in session entries; readOnlyHint is trusted and unverified; Agent children are forced to read, grep, find, ls",
  },
  {
    name: "model roles",
    status: "full",
    note: "judge, worker and scout each map to an ordered provider/model list; spawns of one role rotate through it per session, skipping unavailable models",
  },
  { name: "hooks", status: "missing" },
  { name: "CLAUDE_PLUGIN_ROOT", status: "missing" },
  { name: "CLAUDE_PLUGIN_OPTION", status: "missing" },
  { name: "transcripts", status: "missing" },
  { name: "Monitor", status: "missing" },
  { name: "ScheduleWakeup", status: "missing" },
  { name: "background Bash notifications", status: "missing" },
] as const satisfies readonly Mechanic[];
