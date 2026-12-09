import { lstat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  getMarkdownTheme,
  isToolCallEventType,
} from "@earendil-works/pi-coding-agent";
import { Container, Key, Markdown, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { checkReadOnlyBash } from "./plan-mode-bash.ts";
import {
  EXIT_PLAN_MODE_TOOL,
  isPlanModeActive,
  isPlanModeToolAllowed,
  needsPlanOffMessage,
  normalModeTools,
  PLAN_CONTEXT_ENTRY,
  PLAN_MODE_ENTRY,
  PLAN_OFF_ENTRY,
  type PlanModeSnapshot,
  planModeTools,
  readPlanMode,
  setPlanModeActive,
  unrestrictedBackgroundAgents,
} from "./plan-mode-state.ts";
import { sanitizeInline, sanitizeMultiline } from "./sanitize.ts";

const MAX_PLAN_CHARS = 100_000;

const APPROVE = "Approve and start implementing";
const APPROVE_AND_SAVE = "Approve, save plan.md, and start implementing";
const EDIT_PLAN = "Edit the plan";
const KEEP_PLANNING = "Keep planning";

const ExitPlanModeParams = Type.Object({
  plan: Type.String({
    maxLength: MAX_PLAN_CHARS,
    description:
      "The complete Markdown implementation plan. It must name the files that change, the order of work, the risks, and the tests or commands that prove the change.",
  }),
});

interface ExitPlanModeDetails {
  approved: boolean;
  cancelled: boolean;
  savedPath?: string | undefined;
  error?: string | undefined;
}

interface SavePlanResult {
  path?: string | undefined;
  error?: string | undefined;
}

const PLAN_CONTEXT = `[PLAN MODE ACTIVE]
You are in plan mode: a read-only research and planning mode. The user must approve your plan before any file is changed.

You can:
- Read and search with the active read-only tools, such as read, grep, find, and ls.
- Run bash only for read-only commands. Writes, installs, git mutations, command substitution, output redirection, backslash line continuations, brace expansion, and any $ outside single quotes are blocked; put a literal $ in single quotes.
- Use Agent for read-only exploration. Subagents are restricted to read/grep/find/ls/Skill.
- Use AskUserQuestion for genuine product or preference decisions the repository cannot answer.
- Use TodoWrite to track planning steps if useful.

You must not:
- Modify files, install packages, or change git state.
- Ask the user to leave plan mode just so you can inspect something.

Write the full plan in your reply so the user can read it, then call ExitPlanMode exactly once with the same plan. The plan must be implementable by an engineer who has not seen this conversation. Use this structure:

# Plan: <short title>
## Files that change
<paths, and what changes in each>
## Order of work
1. <step, with the file paths involved>
2. ...
## Risks
<what could break, what is uncertain, and how you will check>
## Proof
<tests or commands that demonstrate the change works>

Cite the requirements, files, and line numbers the plan is based on. If the user asks for changes, revise the plan and call ExitPlanMode again. Commands outside the bash allowlist are blocked in plan mode; name them in the Proof section instead of trying to run them.`;

const PLAN_OFF = `[PLAN MODE OFF]
Plan mode is off. The tools that were active before plan mode are restored. Ignore the earlier plan-mode restrictions; you may now edit files and run normal commands. Follow the user's latest request and any approved plan.`;

function updateStatus(ctx: ExtensionContext): void {
  if (!ctx.hasUI) return;
  ctx.ui.setStatus(
    "plan-mode",
    isPlanModeActive() ? ctx.ui.theme.fg("warning", "⏸ plan") : undefined,
  );
}

function notifyMode(ctx: ExtensionContext, active: boolean): void {
  ctx.ui.notify(
    active
      ? "Plan mode on: read-only research. The agent will ask you to approve its plan."
      : "Plan mode off: previous tool access restored.",
    active ? "warning" : "info",
  );
  const running = unrestrictedBackgroundAgents();
  if (active && running > 0) {
    ctx.ui.notify(
      `${running} background agent${running === 1 ? "" : "s"} started before plan mode keep full tool access. Use /agents to cancel ${running === 1 ? "it" : "them"}.`,
      "warning",
    );
  }
}

async function savePlan(
  ctx: ExtensionContext,
  plan: string,
): Promise<SavePlanResult> {
  const target = join(ctx.cwd, "plan.md");
  const body = `${plan.trimEnd()}\n`;
  try {
    await writeFile(target, body, { encoding: "utf8", flag: "wx" });
    return { path: target };
  } catch (error) {
    const code =
      error instanceof Error && "code" in error
        ? (error as { code?: unknown }).code
        : undefined;
    if (code !== "EEXIST") {
      return {
        error: `Could not write plan.md: ${sanitizeInline(
          error instanceof Error ? error.message : String(error),
          2000,
        )}`,
      };
    }
  }

  const isSymlink = await lstat(target).then(
    (stats) => stats.isSymbolicLink(),
    () => false,
  );
  if (isSymlink) {
    return { error: "plan.md is a symbolic link and was not overwritten." };
  }
  const overwrite = await ctx.ui.confirm(
    "plan.md already exists",
    "Overwrite it with the approved plan?",
  );
  if (!overwrite) {
    return { error: "plan.md already exists and was not overwritten." };
  }
  try {
    await writeFile(target, body, "utf8");
    return { path: target };
  } catch (error) {
    return {
      error: `Could not write plan.md: ${sanitizeInline(
        error instanceof Error ? error.message : String(error),
        2000,
      )}`,
    };
  }
}

function errorResult(message: string): {
  content: { type: "text"; text: string }[];
  details: ExitPlanModeDetails;
  isError: true;
} {
  return {
    content: [{ type: "text", text: message }],
    details: { approved: false, cancelled: false, error: message },
    isError: true,
  };
}

interface EnterPlanModeOptions {
  persist: boolean;
  previousTools?: string[] | undefined;
  contextSent?: boolean | undefined;
}

export function registerPlanMode(pi: ExtensionAPI): void {
  let toolsBeforePlanMode: string[] | undefined;
  let planContextSent = false;

  setPlanModeActive(false);

  function persist(): void {
    const active = isPlanModeActive();
    pi.appendEntry(PLAN_MODE_ENTRY, {
      active,
      ...(active && toolsBeforePlanMode
        ? { previousTools: toolsBeforePlanMode }
        : {}),
    });
  }

  function fallbackNormalTools(): string[] {
    const registered = new Set(pi.getAllTools().map((tool) => tool.name));
    const restored = new Set(normalModeTools(pi.getActiveTools()));
    for (const name of ["write", "edit", "powershell"]) {
      if (registered.has(name)) restored.add(name);
    }
    return [...restored];
  }

  function previousToolsFor(snapshot: PlanModeSnapshot): string[] | undefined {
    if (snapshot.storedActive === true && !snapshot.previousTools) {
      return fallbackNormalTools();
    }
    return snapshot.previousTools;
  }

  function sendPlanContext(): void {
    pi.sendMessage(
      {
        customType: PLAN_CONTEXT_ENTRY,
        content: PLAN_CONTEXT,
        display: false,
      },
      { deliverAs: "steer" },
    );
    planContextSent = true;
  }

  function sendPlanOff(): void {
    pi.sendMessage(
      { customType: PLAN_OFF_ENTRY, content: PLAN_OFF, display: false },
      { deliverAs: "steer" },
    );
  }

  function enterPlanMode(
    ctx: ExtensionContext,
    options: EnterPlanModeOptions,
  ): void {
    const wasActive = isPlanModeActive();
    if (!wasActive) {
      toolsBeforePlanMode = options.previousTools ?? pi.getActiveTools();
      setPlanModeActive(true);
      planContextSent = options.contextSent ?? false;
    } else {
      if (options.previousTools) toolsBeforePlanMode = options.previousTools;
      if (options.contextSent !== undefined) {
        planContextSent = options.contextSent;
      }
    }
    pi.setActiveTools(
      planModeTools(
        toolsBeforePlanMode ?? pi.getActiveTools(),
        pi.getAllTools(),
      ),
    );
    if (options.persist && !wasActive) persist();
    if (!planContextSent) sendPlanContext();
    updateStatus(ctx);
  }

  function exitPlanMode(ctx: ExtensionContext, shouldPersist: boolean): void {
    if (!isPlanModeActive()) {
      updateStatus(ctx);
      return;
    }
    const restore = toolsBeforePlanMode ?? fallbackNormalTools();
    setPlanModeActive(false);
    toolsBeforePlanMode = undefined;
    planContextSent = false;
    pi.setActiveTools(normalModeTools(restore));
    if (shouldPersist) persist();
    sendPlanOff();
    updateStatus(ctx);
  }

  function togglePlanMode(ctx: ExtensionContext): void {
    if (isPlanModeActive()) {
      exitPlanMode(ctx, true);
      notifyMode(ctx, false);
    } else {
      enterPlanMode(ctx, { persist: true });
      notifyMode(ctx, true);
    }
  }

  pi.registerFlag("plan", {
    description: "Start in plan mode (read-only research and approval)",
    type: "boolean",
    default: false,
  });

  pi.registerCommand("plan", {
    description: "Enter or leave read-only plan mode",
    handler: async (args, ctx) => {
      const action = args.trim().toLowerCase();
      if (action === "" || action === "toggle") {
        togglePlanMode(ctx);
        return;
      }
      if (action === "on" || action === "enter") {
        if (isPlanModeActive()) {
          ctx.ui.notify("Plan mode is already on.", "info");
          return;
        }
        enterPlanMode(ctx, { persist: true });
        notifyMode(ctx, true);
        return;
      }
      if (action === "off" || action === "exit") {
        exitPlanMode(ctx, true);
        notifyMode(ctx, false);
        return;
      }
      if (action === "status") {
        ctx.ui.notify(
          isPlanModeActive()
            ? "Plan mode is on (read-only)."
            : "Plan mode is off.",
          "info",
        );
        return;
      }
      ctx.ui.notify("Usage: /plan [on|off|status]", "warning");
    },
  });

  pi.registerShortcut(Key.ctrlAlt("p"), {
    description: "Toggle plan mode",
    handler: async (ctx) => togglePlanMode(ctx),
  });

  pi.registerTool({
    name: EXIT_PLAN_MODE_TOOL,
    label: "Exit Plan Mode",
    description:
      "Present the complete implementation plan to the user and ask them to approve it. Approving leaves plan mode and restores the previous tool set. This tool is only available in plan mode.",
    promptSnippet:
      "Present the complete implementation plan and ask the user to approve it",
    promptGuidelines: [
      "Use ExitPlanMode only in plan mode, after writing the complete plan in your reply.",
      "Do not call ExitPlanMode while the plan is incomplete or while you are still researching.",
    ],
    parameters: ExitPlanModeParams,
    executionMode: "sequential",
    exposure: "model-only",
    defaultActive: false,

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (!isPlanModeActive()) {
        return errorResult(
          "ExitPlanMode is only available in plan mode. Continue with the requested work.",
        );
      }
      if (signal?.aborted) {
        return errorResult("Plan approval was cancelled.");
      }

      const plan = sanitizeMultiline(params.plan, MAX_PLAN_CHARS).trim();
      if (plan.length === 0) {
        return errorResult(
          "The plan was empty. Write the complete plan first.",
        );
      }
      if (!ctx.hasUI) {
        return {
          content: [
            {
              type: "text",
              text: "Plan mode is read-only in this non-interactive session. Present the plan in your reply; no approval is possible here.",
            },
          ],
          details: { approved: false, cancelled: true },
        };
      }

      const choice = await ctx.ui.select(
        "Plan ready. Approve to leave plan mode and start implementing.",
        [APPROVE, APPROVE_AND_SAVE, EDIT_PLAN, KEEP_PLANNING],
      );
      if (choice === undefined) {
        return errorResult("The user dismissed the plan without approving it.");
      }

      if (choice === EDIT_PLAN) {
        const edited = await ctx.ui.editor(
          "Edit the plan to request changes:",
          plan,
        );
        if (edited === undefined || edited.trim().length === 0) {
          return {
            content: [
              {
                type: "text",
                text: "The user cancelled the edit. Plan mode remains active. Continue planning and call ExitPlanMode again when ready.",
              },
            ],
            details: { approved: false, cancelled: true },
          };
        }
        if (edited.trim() === plan) {
          return {
            content: [
              {
                type: "text",
                text: "The user did not change the plan. Plan mode remains active. Ask what should change, or call ExitPlanMode again when ready.",
              },
            ],
            details: { approved: false, cancelled: false },
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `The user edited the plan. Plan mode remains active. Revise the plan using their edits and call ExitPlanMode again.\n\nEdited plan:\n${sanitizeMultiline(
                edited,
                MAX_PLAN_CHARS,
              ).trim()}`,
            },
          ],
          details: { approved: false, cancelled: false },
        };
      }

      if (choice !== APPROVE && choice !== APPROVE_AND_SAVE) {
        return {
          content: [
            {
              type: "text",
              text: "The user chose to keep planning. Plan mode remains active. Continue researching, or call ExitPlanMode again when ready.",
            },
          ],
          details: { approved: false, cancelled: false },
        };
      }

      if (signal?.aborted) {
        return errorResult("Plan approval was cancelled.");
      }

      let savedPath: string | undefined;
      let saveError: string | undefined;
      if (choice === APPROVE_AND_SAVE) {
        const saved = await savePlan(ctx, plan);
        savedPath = saved.path;
        saveError = saved.error;
      }

      exitPlanMode(ctx, true);
      ctx.ui.notify(
        savedPath
          ? `Plan approved. Saved to ${savedPath}.`
          : "Plan approved. Previous tool access restored.",
        "info",
      );

      const lines = [
        "Plan approved. Plan mode is off and the previous tool set is restored.",
        savedPath ? `The approved plan is saved at ${savedPath}.` : undefined,
        saveError ? `Saving plan.md failed: ${saveError}` : undefined,
        "Implement the approved plan now. Follow its order of work and proof. If implementation must depart from the plan, say why before changing course.",
      ].filter((line): line is string => line !== undefined);

      return {
        content: [{ type: "text", text: lines.join("\n") }],
        details: {
          approved: true,
          cancelled: false,
          savedPath,
          error: saveError,
        },
      };
    },

    renderCall(args, theme) {
      const plan =
        typeof args.plan === "string"
          ? sanitizeMultiline(args.plan, MAX_PLAN_CHARS).trim()
          : "";
      const title = /^#\s+(.+)$/m.exec(plan)?.[1];
      const container = new Container();
      container.addChild(
        new Text(
          theme.fg("toolTitle", theme.bold("ExitPlanMode ")) +
            theme.fg(
              "accent",
              sanitizeInline(title ?? `${plan.length} character plan`, 200),
            ),
          0,
          0,
        ),
      );
      if (plan.length > 0) {
        container.addChild(new Markdown(plan, 0, 0, getMarkdownTheme()));
      }
      return container;
    },

    renderResult(result, _options, theme) {
      const details = result.details as ExitPlanModeDetails | undefined;
      if (!details) {
        const text = result.content[0];
        return new Text(
          text?.type === "text" ? sanitizeInline(text.text, 2000) : "",
          0,
          0,
        );
      }
      if (details.approved) {
        return new Text(
          theme.fg("success", "✓ Plan approved") +
            (details.savedPath
              ? theme.fg("dim", ` · ${sanitizeInline(details.savedPath, 500)}`)
              : ""),
          0,
          0,
        );
      }
      if (details.error) {
        return new Text(
          theme.fg("error", sanitizeInline(details.error, 2000)),
          0,
          0,
        );
      }
      if (details.cancelled) {
        return new Text(theme.fg("warning", "Plan not approved"), 0, 0);
      }
      return new Text(theme.fg("accent", "Plan kept in planning"), 0, 0);
    },
  });

  function desiredPlanMode(snapshot: PlanModeSnapshot): boolean {
    return snapshot.storedActive ?? pi.getFlag("plan") === true;
  }

  pi.on("tool_call", async (event) => {
    if (!isPlanModeActive()) return;
    if (event.toolName === EXIT_PLAN_MODE_TOOL) return;

    if (isToolCallEventType<"Agent", { isolation?: unknown }>("Agent", event)) {
      if (event.input.isolation === "worktree") {
        return {
          block: true,
          reason:
            "Plan mode blocks Agent worktree isolation because it creates and deletes git branches. Use the current working directory for read-only exploration.",
        };
      }
      return;
    }

    if (isToolCallEventType("bash", event)) {
      const verdict = checkReadOnlyBash(event.input.command);
      if (!verdict.allowed) {
        return {
          block: true,
          reason: `Plan mode blocked this bash command: ${verdict.reason}. Command: ${sanitizeInline(
            event.input.command,
            2000,
          )}`,
        };
      }
      return;
    }

    const tool = pi
      .getAllTools()
      .find((candidate) => candidate.name === event.toolName);
    if (!isPlanModeToolAllowed(event.toolName, tool)) {
      return {
        block: true,
        reason: `Plan mode blocks ${event.toolName} because it is not a known read-only tool. Use read/grep/find/ls, an annotated read-only tool, or leave plan mode with /plan off.`,
      };
    }
  });

  pi.on("session_start", async (_event, ctx) => {
    setPlanModeActive(false);
    toolsBeforePlanMode = undefined;
    planContextSent = false;

    const snapshot = readPlanMode(ctx.sessionManager.getBranch());
    if (desiredPlanMode(snapshot)) {
      enterPlanMode(ctx, {
        persist:
          snapshot.storedActive === undefined && pi.getFlag("plan") === true,
        previousTools: previousToolsFor(snapshot),
        contextSent: snapshot.contextSent,
      });
      return;
    }
    if (needsPlanOffMessage(snapshot)) sendPlanOff();
    updateStatus(ctx);
  });

  pi.on("session_tree", async (_event, ctx) => {
    const snapshot = readPlanMode(ctx.sessionManager.getBranch());
    if (desiredPlanMode(snapshot)) {
      enterPlanMode(ctx, {
        persist: false,
        previousTools: isPlanModeActive()
          ? snapshot.previousTools
          : previousToolsFor(snapshot),
        contextSent: snapshot.contextSent,
      });
      return;
    }
    if (isPlanModeActive()) {
      if (snapshot.previousTools) toolsBeforePlanMode = snapshot.previousTools;
      exitPlanMode(ctx, false);
      return;
    }
    if (needsPlanOffMessage(snapshot)) sendPlanOff();
    updateStatus(ctx);
  });

  pi.on("session_compact", async (_event, ctx) => {
    const snapshot = readPlanMode(ctx.sessionManager.getBranch());
    if (isPlanModeActive()) {
      sendPlanContext();
      return;
    }
    if (needsPlanOffMessage(snapshot)) sendPlanOff();
  });
}
