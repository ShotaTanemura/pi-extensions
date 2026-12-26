import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { Key, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { hasRunningAgents } from "./agent-tool.ts";
import {
  applyPlanFence,
  isToolAllowedInPlanMode,
  PLAN_MODE_TOOL,
  type PlanToolInfo,
  restoreAfterPlanFence,
} from "./plan-mode-policy.ts";
import { readOnlyShellError } from "./plan-mode-shell.ts";
import {
  PLAN_MODE_ENTRY,
  type PlanModeState,
  reconstructPlanMode,
} from "./plan-mode-state.ts";
import {
  PLAN_REVIEW_OPTIONS,
  type PlanReviewAction,
  showPlanReview,
} from "./plan-mode-view.ts";
import { sanitizeMultiline } from "./sanitize.ts";

const STATUS_KEY = "plan-mode";
const STATUS_TEXT = "Plan mode";
const PLAN_MODE_SECTION = "plan-mode";

const PLAN_MODE_PROMPT = `Plan mode is active. Explore and analyze the repository without changing it.
- Only read-only tools are available. Built-in edit and write, plus SendMessage, are blocked.
- bash allows only a strict read-only command allowlist; powershell is blocked.
- When the plan is ready, call ExitPlanMode with the full plan in the plan parameter.
- ExitPlanMode can request approval through the interactive TUI or an RPC client that handles extension UI dialogs. If it reports that approval is unavailable, present the plan in your response and do not call ExitPlanMode again.
Do not modify files, install packages, or run commands with side effects.`;

const ExitPlanModeParams = Type.Object({
  plan: Type.String({
    maxLength: 100_000,
    description: "The complete implementation plan for the user to review",
  }),
});

interface ExitPlanModeDetails {
  action: PlanReviewAction | "unavailable";
  plan: string;
  feedback?: string | undefined;
}

const RPC_REVIEW_TITLE_PREFIX =
  "Review this plan and choose a review decision:";

const RPC_REVIEW_OPTIONS = [
  ...PLAN_REVIEW_OPTIONS,
  { action: "cancel" as const, label: "Cancel" },
];

function rpcReviewAction(choice: string | undefined): PlanReviewAction {
  return (
    RPC_REVIEW_OPTIONS.find((option) => option.label === choice)?.action ??
    "cancel"
  );
}

async function withAbort<T>(
  start: () => Promise<T>,
  signal: AbortSignal | undefined,
  abortedValue: T,
): Promise<T> {
  if (!signal) return start();
  if (signal.aborted) return abortedValue;
  let onAbort = (): void => {};
  const aborted = new Promise<T>((resolve) => {
    onAbort = () => resolve(abortedValue);
    signal.addEventListener("abort", onAbort, { once: true });
  });
  try {
    return await Promise.race([start(), aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

function arraysEqual(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function textResult(text: string, details: ExitPlanModeDetails) {
  return {
    content: [{ type: "text" as const, text }],
    details,
  };
}

export function registerPlanMode(pi: ExtensionAPI): void {
  let enabled = false;
  let removedTools: string[] = [];
  let plan: string | undefined;
  let pendingApproval = false;
  let generation = 0;

  pi.registerFlag("plan", {
    description:
      "Start in plan mode when the current branch has no saved plan-mode state",
    type: "boolean",
    default: false,
  });

  pi.registerFlag("rpc-dialogs", {
    description: "Allow plan approval through RPC extension UI dialogs",
    type: "boolean",
    default: false,
  });

  const rpcDialogsEnabled = (ctx: ExtensionContext): boolean =>
    ctx.mode === "rpc" && ctx.hasUI && pi.getFlag("rpc-dialogs") === true;

  function snapshot(): PlanModeState {
    const state: PlanModeState = {
      enabled,
      removedTools: [...removedTools],
    };
    if (plan !== undefined) state.plan = plan;
    return state;
  }

  function persistState(): void {
    pi.appendEntry(PLAN_MODE_ENTRY, snapshot());
  }

  function reapplyFence(persistChange = true): void {
    if (!enabled) return;
    const active = pi.getActiveTools();
    const result = applyPlanFence(active, pi.getAllTools(), removedTools);
    const removedChanged = !arraysEqual(removedTools, result.removedTools);
    removedTools = result.removedTools;
    if (!arraysEqual(active, result.activeTools))
      pi.setActiveTools(result.activeTools);
    if (removedChanged && persistChange) persistState();
  }

  function restoreTools(): void {
    const active = pi.getActiveTools();
    const restored = restoreAfterPlanFence(active, removedTools);
    if (!arraysEqual(active, restored)) pi.setActiveTools(restored);
  }

  function setStatus(ctx: ExtensionContext, active: boolean): void {
    ctx.ui.setStatus(STATUS_KEY, active ? STATUS_TEXT : undefined);
  }

  function notifyEnabled(ctx: ExtensionContext): void {
    ctx.ui.notify(
      "Plan mode enabled. Only read-only tools are available; use /plan to exit.",
      "info",
    );
  }

  function notifyDisabled(ctx: ExtensionContext): void {
    ctx.ui.notify("Plan mode disabled. Full tool access restored.", "info");
  }

  function enterPlanMode(ctx: ExtensionContext, notify = true): void {
    enabled = true;
    removedTools = [];
    plan = undefined;
    reapplyFence(false);
    setStatus(ctx, true);
    if (notify) notifyEnabled(ctx);
    persistState();
  }

  function leavePlanMode(ctx: ExtensionContext, notify = true): void {
    restoreTools();
    enabled = false;
    removedTools = [];
    setStatus(ctx, false);
    if (notify) notifyDisabled(ctx);
    persistState();
  }

  function restoreFromBranch(
    ctx: ExtensionContext,
    useStartFlag: boolean,
  ): void {
    const wasEnabled = enabled;
    restoreTools();
    const reconstructed = reconstructPlanMode(ctx.sessionManager.getBranch());
    if (reconstructed.found) {
      enabled = reconstructed.enabled;
      removedTools = [...reconstructed.removedTools];
      plan = reconstructed.plan;
    } else if (useStartFlag && pi.getFlag("plan") === true) {
      enabled = true;
      removedTools = [];
      plan = undefined;
    } else {
      enabled = false;
      removedTools = [];
      plan = undefined;
    }

    if (enabled) {
      const beforeRemoved = [...removedTools];
      reapplyFence(false);
      setStatus(ctx, true);
      if (!reconstructed.found || !arraysEqual(beforeRemoved, removedTools))
        persistState();
      if (!wasEnabled || !reconstructed.found) notifyEnabled(ctx);
    } else {
      setStatus(ctx, false);
      if (wasEnabled) notifyDisabled(ctx);
    }
  }

  function togglePlanMode(ctx: ExtensionContext): void {
    if (pendingApproval) {
      ctx.ui.notify(
        "Plan review is in progress. Finish or cancel the review before toggling plan mode.",
        "warning",
      );
      return;
    }
    if (!enabled) {
      if (hasRunningAgents(pi)) {
        ctx.ui.notify(
          "Cannot enter plan mode while subagents are running or queued. Wait for them or cancel with /agents.",
          "warning",
        );
        return;
      }
      enterPlanMode(ctx);
      return;
    }
    leavePlanMode(ctx);
  }

  function rememberPlan(planText: string): void {
    if (plan === planText) return;
    plan = planText;
    if (enabled) persistState();
  }

  pi.registerCommand("plan", {
    description: "Toggle plan mode (read-only exploration)",
    handler: async (_args, ctx) => {
      togglePlanMode(ctx);
    },
  });

  pi.registerShortcut(Key.ctrlAlt("p"), {
    description: "Toggle plan mode",
    handler: async (ctx) => {
      if (ctx.mode !== "tui") return;
      togglePlanMode(ctx);
    },
  });

  pi.on("session_start", async (_event, ctx) => {
    generation++;
    pendingApproval = false;
    restoreFromBranch(ctx, true);
  });

  pi.on("session_tree", async (_event, ctx) => {
    generation++;
    pendingApproval = false;
    restoreFromBranch(ctx, false);
  });

  pi.on("session_compact", async () => {
    generation++;
    pendingApproval = false;
    if (enabled) reapplyFence();
  });

  pi.on("mcp_servers_change", async () => {
    if (enabled) reapplyFence();
  });

  pi.on("input", async () => {
    if (enabled) reapplyFence();
  });

  pi.on("before_agent_start", async (event) => {
    if (!enabled) {
      delete event.systemPromptOptions.sections[PLAN_MODE_SECTION];
      return;
    }
    reapplyFence();
    event.systemPromptOptions.sections[PLAN_MODE_SECTION] = PLAN_MODE_PROMPT;
  });

  pi.on("tool_call", async (event) => {
    if (enabled) {
      reapplyFence();
      if (event.toolName === "powershell") {
        return {
          block: true,
          reason:
            "Plan mode blocks powershell because no read-only PowerShell grammar is available.",
        };
      }
      if (event.toolName === PLAN_MODE_TOOL && pendingApproval) {
        return {
          block: true,
          reason:
            "Plan mode already has a plan review pending. Wait for the user's decision before calling ExitPlanMode again.",
        };
      }
      if (event.toolName === "Agent") {
        const input = event.input as { isolation?: unknown };
        if (input.isolation === "worktree") {
          return {
            block: true,
            reason:
              "Plan mode refuses isolation: worktree because creating a worktree writes to the repository.",
          };
        }
      }
      const tools = pi.getAllTools();
      const found = tools.find((tool) => tool.name === event.toolName);
      const info: PlanToolInfo = found ?? { name: event.toolName };
      if (!isToolAllowedInPlanMode(info)) {
        return {
          block: true,
          reason: `Plan mode blocked ${event.toolName}: only read-only tools are allowed. Use /plan to exit plan mode.`,
        };
      }
      if (event.toolName === "bash" && info.sourceInfo?.source === "builtin") {
        const command = isToolCallEventType("bash", event)
          ? event.input.command
          : undefined;
        if (typeof command !== "string") {
          return {
            block: true,
            reason: "Plan mode blocked bash: the command input is missing.",
          };
        }
        const error = readOnlyShellError(command);
        if (error) {
          return {
            block: true,
            reason: `Plan mode blocked bash command: ${error}`,
          };
        }
      }
      return;
    }
    if (event.toolName === PLAN_MODE_TOOL) {
      return {
        block: true,
        reason: "ExitPlanMode is only available while plan mode is active.",
      };
    }
    return;
  });

  pi.registerTool({
    name: PLAN_MODE_TOOL,
    defaultActive: false,
    label: "Exit Plan Mode",
    description:
      "Submit the completed plan for user approval and leave plan mode. Pass the full plan text. Approval is available in the interactive TUI or through an RPC client that handles extension UI dialogs; print and json modes must present the plan in the response instead.",
    promptSnippet: "Submit the completed plan for approval and exit plan mode",
    promptGuidelines: [
      "Call ExitPlanMode with the complete plan when plan mode work is ready for review.",
      "ExitPlanMode requests approval through the interactive TUI or an RPC client that handles extension UI dialogs.",
      "When approval is unavailable, present the plan in your response after ExitPlanMode reports it is unavailable and do not call ExitPlanMode again.",
    ],
    parameters: ExitPlanModeParams,
    executionMode: "sequential",
    exposure: "model-only",

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (!enabled) {
        return {
          ...textResult(
            "ExitPlanMode is only available while plan mode is active.",
            {
              action: "cancel",
              plan: params.plan,
            },
          ),
          isError: true,
        };
      }
      if (pendingApproval) {
        return {
          ...textResult(
            "Plan mode already has a plan review pending. Wait for the user's decision before calling ExitPlanMode again.",
            { action: "cancel", plan: params.plan },
          ),
          isError: true,
        };
      }
      if (signal?.aborted) {
        return textResult("Plan review was cancelled. Stay in plan mode.", {
          action: "cancel",
          plan: params.plan,
        });
      }

      const planText = sanitizeMultiline(params.plan, 100_000).trim();
      if (planText.length === 0) {
        return {
          ...textResult(
            "The plan is empty. Write the full plan and call ExitPlanMode again.",
            { action: "cancel", plan: "" },
          ),
          isError: true,
        };
      }
      rememberPlan(planText);

      const isTui = ctx.mode === "tui";
      const isRpc = rpcDialogsEnabled(ctx);
      if (!isTui && !isRpc) {
        return textResult(
          "Plan approval requires an interactive TUI or an RPC client that handles extension UI dialogs. Stay in plan mode, present the plan to the user in your response, and do not call ExitPlanMode again.",
          { action: "unavailable", plan: planText },
        );
      }

      const reviewGeneration = generation;
      pendingApproval = true;
      try {
        let action: PlanReviewAction;
        if (isTui) {
          const outcome: { action: PlanReviewAction } = await showPlanReview(
            ctx,
            planText,
            signal,
          );
          action = outcome.action;
        } else {
          const choice = await withAbort(
            () =>
              ctx.ui.select(
                `${RPC_REVIEW_TITLE_PREFIX}\n\n${planText}`,
                RPC_REVIEW_OPTIONS.map((option) => option.label),
                signal
                  ? { signal, blockedKind: "permission" }
                  : { blockedKind: "permission" },
              ),
            signal,
            undefined,
          );
          action = rpcReviewAction(choice);
        }
        if (reviewGeneration !== generation) {
          return textResult(
            "Plan review was discarded because the session changed. Stay in plan mode.",
            { action: "cancel", plan: planText },
          );
        }
        if (signal?.aborted) {
          return textResult("Plan review was cancelled. Stay in plan mode.", {
            action: "cancel",
            plan: planText,
          });
        }

        switch (action) {
          case "execute": {
            leavePlanMode(ctx, false);
            try {
              pi.sendMessage(
                {
                  customType: "plan-approved",
                  content: "The user approved the plan. Implement it now.",
                  display: false,
                },
                { deliverAs: "followUp", triggerTurn: true },
              );
            } catch {
              // The extension instance can be stale after a session replacement.
            }
            ctx.ui.notify(
              "Plan approved. Full tool access restored; starting implementation.",
              "info",
            );
            return textResult("Plan approved. Implement the plan now.", {
              action: "execute",
              plan: planText,
            });
          }
          case "keep":
            return textResult(
              "The user chose to keep planning. Stay in plan mode and continue refining the plan.",
              { action: "keep", plan: planText },
            );
          case "refine": {
            const feedback = isRpc
              ? await withAbort(
                  () =>
                    ctx.ui.editor("Refine the plan (feedback for the model)"),
                  signal,
                  undefined,
                )
              : await ctx.ui.editor("Refine the plan (feedback for the model)");
            if (reviewGeneration !== generation || (isTui && signal?.aborted)) {
              return textResult(
                "Plan review was discarded because the session changed. Stay in plan mode.",
                { action: "cancel", plan: planText },
              );
            }
            if (signal?.aborted) {
              return textResult(
                "Plan review was cancelled. Stay in plan mode.",
                {
                  action: "cancel",
                  plan: planText,
                },
              );
            }
            if (feedback === undefined) {
              return textResult(
                "Plan refinement was cancelled. Stay in plan mode.",
                { action: "cancel", plan: planText },
              );
            }
            if (isRpc && feedback.trim().length === 0) {
              return textResult(
                "No refinement feedback was provided. Stay in plan mode and ask the user what to change before calling ExitPlanMode again.",
                { action: "keep", plan: planText },
              );
            }
            return textResult(
              `The user wants to refine the plan. Feedback:\n\n${feedback}\n\nStay in plan mode, revise the plan, and call ExitPlanMode again when ready.`,
              { action: "refine", plan: planText, feedback },
            );
          }
          case "cancel":
            return textResult("Plan review was cancelled. Stay in plan mode.", {
              action: "cancel",
              plan: planText,
            });
        }
      } finally {
        if (reviewGeneration === generation) pendingApproval = false;
      }
    },

    renderCall(args, theme) {
      const lines = sanitizeMultiline(args.plan, 100_000).split("\n").length;
      return new Text(
        theme.fg("toolTitle", theme.bold("ExitPlanMode ")) +
          theme.fg("accent", `${lines} line${lines === 1 ? "" : "s"}`),
        0,
        0,
      );
    },

    renderResult(result, { expanded }, theme) {
      const details = result.details as ExitPlanModeDetails | undefined;
      const action = details?.action;
      const label =
        action === "execute"
          ? theme.fg("success", "✓ approved")
          : action === "refine"
            ? theme.fg("accent", "✎ refine")
            : action === "keep"
              ? theme.fg("warning", "keep planning")
              : action === "unavailable"
                ? theme.fg("warning", "approval unavailable")
                : theme.fg("muted", "cancelled");
      const content = result.content[0];
      const text =
        content?.type === "text"
          ? sanitizeMultiline(content.text, expanded ? 20_000 : 2000)
          : "";
      const plan =
        expanded && details?.plan
          ? `\n${theme.fg("muted", sanitizeMultiline(details.plan, 20_000))}`
          : "";
      return new Text(
        `${label}${text ? `\n${theme.fg("muted", text)}` : ""}${plan}`,
        0,
        0,
      );
    },
  });
}
