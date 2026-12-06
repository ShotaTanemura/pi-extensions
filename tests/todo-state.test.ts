import { describe, expect, test } from "bun:test";

import {
  allTodosCompleted,
  completedCount,
  normalizeTodos,
  reconstructTodos,
  todoPlainLines,
  todoSummary,
} from "../src/todo-state.ts";

describe("todo normalization", () => {
  test("normalizes statuses and defaults activeForm", () => {
    const todos = normalizeTodos([
      { content: "First", status: "in_progress" },
      {
        content: "Second",
        status: "completed",
        activeForm: "Finishing second",
      },
      { content: "Third", status: "unknown" },
    ]);
    expect(todos).toEqual([
      { content: "First", status: "in_progress", activeForm: "First" },
      {
        content: "Second",
        status: "completed",
        activeForm: "Finishing second",
      },
      { content: "Third", status: "pending", activeForm: "Third" },
    ]);
  });

  test("caps list size and drops empty content", () => {
    const todos = normalizeTodos(
      Array.from({ length: 150 }, (_, index) => ({
        content: `Task ${index}`,
        status: "pending",
      })),
    );
    expect(todos.length).toBe(100);
    expect(normalizeTodos([{ content: "   ", status: "pending" }])).toEqual([]);
  });

  test("reconstructs the last TodoWrite result on the branch", () => {
    const entries = [
      {
        type: "message",
        message: {
          role: "toolResult",
          toolName: "TodoWrite",
          details: { todos: [{ content: "Old", status: "pending" }] },
        },
      },
      { type: "message", message: { role: "assistant" } },
      {
        type: "message",
        message: {
          role: "toolResult",
          toolName: "TodoWrite",
          details: { todos: [{ content: "New", status: "completed" }] },
        },
      },
    ];
    expect(reconstructTodos(entries)).toEqual([
      { content: "New", status: "completed", activeForm: "New" },
    ]);
  });

  test("summarizes progress", () => {
    const todos = normalizeTodos([
      { content: "A", status: "completed" },
      { content: "B", status: "pending" },
    ]);
    expect(completedCount(todos)).toBe(1);
    expect(todoSummary(todos)).toBe("1/2 completed");
    expect(allTodosCompleted(todos)).toBe(false);
    expect(todoPlainLines(todos)).toEqual(["✓ A", "□ B"]);
  });
});
