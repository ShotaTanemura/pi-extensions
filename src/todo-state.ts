import { sanitizeInline } from "./sanitize.ts";

export type TodoStatus = "pending" | "in_progress" | "completed";

export interface Todo {
  content: string;
  status: TodoStatus;
  activeForm: string;
}

export interface TodoDetails {
  todos: Todo[];
  error?: string;
}

interface SessionEntryLike {
  type: string;
  message?: {
    role?: string;
    toolName?: string;
    details?: unknown;
  };
}

const MAX_TODOS = 100;
const MAX_CONTENT = 500;

export function normalizeTodos(input: unknown): Todo[] {
  if (!Array.isArray(input)) return [];
  return input
    .slice(0, MAX_TODOS)
    .map((item) => {
      const value = item as Partial<Todo> | undefined;
      const content =
        typeof value?.content === "string"
          ? sanitizeInline(value.content.slice(0, MAX_CONTENT), MAX_CONTENT)
          : "";
      const status: TodoStatus =
        value?.status === "completed" ||
        value?.status === "in_progress" ||
        value?.status === "pending"
          ? value.status
          : "pending";
      const candidateActiveForm =
        typeof value?.activeForm === "string"
          ? sanitizeInline(value.activeForm.slice(0, MAX_CONTENT), MAX_CONTENT)
          : "";
      const activeForm =
        candidateActiveForm.length > 0 ? candidateActiveForm : content;
      return { content, status, activeForm };
    })
    .filter((todo) => todo.content.length > 0);
}

export function reconstructTodos(entries: SessionEntryLike[]): Todo[] {
  let todos: Todo[] = [];
  for (const entry of entries) {
    if (entry.type !== "message") continue;
    const message = entry.message;
    if (
      !message ||
      message.role !== "toolResult" ||
      message.toolName !== "TodoWrite"
    )
      continue;
    const details = message.details as Partial<TodoDetails> | undefined;
    if (details) todos = normalizeTodos(details.todos);
  }
  return todos;
}

export function completedCount(todos: Todo[]): number {
  return todos.filter((todo) => todo.status === "completed").length;
}

export function allTodosCompleted(todos: Todo[]): boolean {
  return todos.length > 0 && todos.every((todo) => todo.status === "completed");
}

export function todoSummary(todos: Todo[]): string {
  if (todos.length === 0) return "No todos";
  return `${completedCount(todos)}/${todos.length} completed`;
}

export function todoPlainLines(todos: Todo[]): string[] {
  return todos.map((todo) => {
    const icon =
      todo.status === "completed"
        ? "✓"
        : todo.status === "in_progress"
          ? "■"
          : "□";
    const text = todo.status === "in_progress" ? todo.activeForm : todo.content;
    return `${icon} ${text}`;
  });
}
