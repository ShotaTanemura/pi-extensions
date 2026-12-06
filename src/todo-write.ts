import { StringEnum } from "@earendil-works/pi-ai";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { matchesKey, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { sanitizeInline } from "./sanitize.ts";
import {
  allTodosCompleted,
  normalizeTodos,
  reconstructTodos,
  type Todo,
  type TodoDetails,
  todoPlainLines,
  todoSummary,
} from "./todo-state.ts";

const TodoSchema = Type.Object({
  content: Type.String({
    maxLength: 500,
    description: "Imperative description of the task",
  }),
  status: StringEnum(["pending", "in_progress", "completed"] as const, {
    description: "Current status of the task",
  }),
  activeForm: Type.String({
    maxLength: 500,
    description: "Present continuous form shown while the task is in progress",
  }),
});

const TodoWriteParams = Type.Object({
  todos: Type.Array(TodoSchema, {
    maxItems: 100,
    description: "The complete todo list. This replaces the previous list.",
  }),
});

function reconstruct(ctx: ExtensionContext): Todo[] {
  return reconstructTodos(
    ctx.sessionManager.getBranch() as Parameters<typeof reconstructTodos>[0],
  );
}

type Theme = ExtensionContext["ui"]["theme"];

function todoLine(theme: Theme, todo: Todo): string {
  const content = sanitizeInline(todo.content, 500);
  const activeForm = sanitizeInline(todo.activeForm, 500);
  if (todo.status === "completed") {
    return (
      theme.fg("success", "✓ ") + theme.fg("dim", theme.strikethrough(content))
    );
  }
  if (todo.status === "in_progress") {
    return theme.fg("accent", "■ ") + theme.fg("text", activeForm);
  }
  return theme.fg("muted", "□ ") + theme.fg("muted", content);
}

function updateWidget(ctx: ExtensionContext, todos: Todo[]): void {
  if (!ctx.hasUI) return;
  if (todos.length === 0) {
    ctx.ui.setWidget("claude-todos", undefined);
    return;
  }
  const theme = ctx.ui.theme;
  const lines = todos.map((todo) => todoLine(theme, todo));
  lines.push(theme.fg("dim", todoSummary(todos)));
  ctx.ui.setWidget("claude-todos", lines, { placement: "aboveEditor" });
}

class TodoListComponent {
  private readonly todos: Todo[];
  private readonly theme: Theme;
  private readonly onClose: () => void;
  private cachedWidth?: number | undefined;
  private cachedLines?: string[] | undefined;

  constructor(todos: Todo[], theme: Theme, onClose: () => void) {
    this.todos = todos;
    this.theme = theme;
    this.onClose = onClose;
  }

  handleInput(data: string): void {
    if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c"))
      this.onClose();
  }

  render(width: number): string[] {
    if (this.cachedLines && this.cachedWidth === width) return this.cachedLines;
    const theme = this.theme;
    const lines: string[] = [""];
    const title = theme.fg("accent", " Todos ");
    lines.push(
      truncateToWidth(
        theme.fg("borderMuted", "─".repeat(3)) +
          title +
          theme.fg("borderMuted", "─".repeat(Math.max(0, width - 10))),
        width,
      ),
    );
    lines.push("");
    if (this.todos.length === 0) {
      lines.push(
        truncateToWidth(`  ${theme.fg("dim", "No todos yet.")}`, width),
      );
    } else {
      lines.push(
        truncateToWidth(
          `  ${theme.fg("muted", todoSummary(this.todos))}`,
          width,
        ),
      );
      lines.push("");
      for (const todo of this.todos) {
        lines.push(truncateToWidth(`  ${todoLine(theme, todo)}`, width));
      }
    }
    lines.push("");
    lines.push(
      truncateToWidth(`  ${theme.fg("dim", "Press Escape to close")}`, width),
    );
    lines.push("");
    this.cachedWidth = width;
    this.cachedLines = lines;
    return lines;
  }

  invalidate(): void {
    this.cachedWidth = undefined;
    this.cachedLines = undefined;
  }
}

export function registerTodoWrite(pi: ExtensionAPI): void {
  let todos: Todo[] = [];

  const loadFromBranch = (ctx: ExtensionContext): void => {
    todos = reconstruct(ctx);
    updateWidget(ctx, todos);
  };

  pi.on("session_start", async (_event, ctx) => loadFromBranch(ctx));
  pi.on("session_tree", async (_event, ctx) => loadFromBranch(ctx));

  pi.registerTool({
    name: "TodoWrite",
    label: "TodoWrite",
    description:
      "Replace the current todo list. Use this to open a playbook's steps before starting work and to keep status current as steps finish.",
    promptSnippet:
      "Replace the complete todo list with the current task statuses",
    promptGuidelines: [
      "Use TodoWrite with the complete list on every call; it replaces the previous list.",
      "When a workflow says to open a TodoWrite list, put that workflow's steps first, copied verbatim.",
    ],
    parameters: TodoWriteParams,
    executionMode: "sequential",

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (signal?.aborted) {
        return {
          content: [{ type: "text", text: "Todo update was cancelled." }],
          details: {
            todos: [...todos],
            error: "Todo update was cancelled.",
          } as TodoDetails,
          isError: true,
        };
      }
      todos = normalizeTodos(params.todos);
      updateWidget(ctx, todos);
      const details: TodoDetails = { todos: [...todos] };
      const lines = todoPlainLines(todos);
      const text =
        todos.length === 0
          ? "Todo list cleared."
          : `${todoSummary(todos)}\n${lines.join("\n")}${allTodosCompleted(todos) ? "\nAll todos completed." : ""}`;
      return { content: [{ type: "text", text }], details };
    },

    renderCall(args, theme) {
      const list = Array.isArray(args.todos) ? args.todos : [];
      return new Text(
        theme.fg("toolTitle", theme.bold("TodoWrite ")) +
          theme.fg("accent", `${list.length} todos`),
        0,
        0,
      );
    },

    renderResult(result, { expanded }, theme) {
      const details = result.details as TodoDetails | undefined;
      if (!details) {
        const text = result.content[0];
        return new Text(
          text?.type === "text" ? sanitizeInline(text.text, 2000) : "",
          0,
          0,
        );
      }
      if (details.error)
        return new Text(
          theme.fg("error", sanitizeInline(details.error, 500)),
          0,
          0,
        );
      const list = Array.isArray(details.todos) ? details.todos : [];
      if (list.length === 0) return new Text(theme.fg("dim", "No todos"), 0, 0);
      const shown = expanded ? list : list.slice(0, 8);
      const lines = shown.map((todo) => todoLine(theme, todo));
      if (!expanded && list.length > shown.length) {
        lines.push(theme.fg("dim", `... ${list.length - shown.length} more`));
      }
      lines.push(theme.fg("muted", todoSummary(list)));
      return new Text(lines.join("\n"), 0, 0);
    },
  });

  pi.registerCommand("todos", {
    description: "Show the current todo list",
    handler: async (_args, ctx) => {
      todos = reconstruct(ctx);
      if (ctx.mode !== "tui") {
        ctx.ui.notify(
          todos.length === 0 ? "No todos." : todoPlainLines(todos).join("\n"),
          "info",
        );
        return;
      }
      await ctx.ui.custom<void>((_tui, theme, _kb, done) => {
        return new TodoListComponent(todos, theme, () => done());
      });
    },
  });
}
