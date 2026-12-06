import { describe, expect, test } from "bun:test";

import {
  allAnswered,
  type Answer,
  formatQuestionnaireResult,
  normalizeQuestions,
  parseMultiSelectInput,
  selectedLabels,
  toggleIndex,
  toggleMultiSelectEdit,
  truncateHeader,
} from "../src/question-state.ts";

function at<T>(items: T[], index: number): T {
  const item = items[index];
  if (!item) throw new Error(`missing fixture at index ${index}`);
  return item;
}

const questions = normalizeQuestions([
  {
    header: "A very long header",
    question: "Which scope?",
    options: [{ label: "Small" }, { label: "Large" }],
  },
  {
    header: "Tests",
    question: "Which tests?",
    options: [{ label: "Unit" }, { label: "Integration" }],
    multiSelect: true,
  },
]);

describe("question state", () => {
  test("truncates headers and assigns ids", () => {
    expect(truncateHeader("A very long header", "Q1")).toBe("A very long ");
    expect(at(questions, 0).id).toBe("q1");
    expect(at(questions, 0).header.length).toBe(12);
  });

  test("sanitizes headers and option text", () => {
    const safe = normalizeQuestions([
      {
        header: "\u001b[31mHead\u0007",
        question: "Pick\u001b[0m one",
        options: [{ label: "A\u0007", description: "B\u001b[31m" }],
      },
    ]);
    expect(at(safe, 0).header).not.toContain("\u001b");
    expect(at(safe, 0).question).not.toContain("\u001b");
    expect(at(at(safe, 0).options, 0).label).not.toContain("\u0007");
    expect(at(at(safe, 0).options, 0).description).not.toContain("\u001b");
  });

  test("toggles multi-select indices", () => {
    const first = toggleIndex(new Set(), 1);
    expect([...first]).toEqual([1]);
    const second = toggleIndex(first, 1);
    expect([...second]).toEqual([]);
  });

  test("parses multi-select input, deduplicating and dropping invalid values", () => {
    expect(parseMultiSelectInput("1, 2,2, 0, 9, abc", 3)).toEqual([0, 1]);
    expect(parseMultiSelectInput("abc, 0", 3)).toEqual([]);
    expect(parseMultiSelectInput("1abc, 2", 3)).toEqual([1]);
  });

  test("does not silently drop options beyond four", () => {
    const wide = normalizeQuestions([
      {
        header: "Wide",
        question: "Pick",
        options: [
          { label: "A" },
          { label: "B" },
          { label: "C" },
          { label: "D" },
          { label: "E" },
        ],
      },
    ]);
    expect(at(wide, 0).options.length).toBe(5);
  });

  test("clears a saved multi-select answer when the user edits the selection", () => {
    const answers = new Map<string, Answer>();
    const selected = new Map<string, Set<number>>();
    answers.set("q2", {
      id: "q2",
      header: "Tests",
      question: "Q2",
      labels: ["Unit"],
      wasCustom: false,
      indices: [1],
    });
    selected.set("q2", new Set([0]));
    toggleMultiSelectEdit(answers, selected, at(questions, 1), 0);
    expect(answers.has("q2")).toBe(false);
    expect([...(selected.get("q2") ?? [])]).toEqual([]);
  });

  test("maps selected indices to labels", () => {
    expect(selectedLabels(at(questions, 1), new Set([0, 1]))).toEqual([
      "Unit",
      "Integration",
    ]);
  });

  test("tracks completion", () => {
    const answers = new Map<string, Answer>();
    expect(allAnswered(questions, answers)).toBe(false);
    answers.set("q1", {
      id: "q1",
      header: "A very long ",
      question: "Q1",
      labels: ["Small"],
      wasCustom: false,
      indices: [1],
    });
    expect(allAnswered(questions, answers)).toBe(false);
    answers.set("q2", {
      id: "q2",
      header: "Tests",
      question: "Q2",
      labels: ["Unit"],
      wasCustom: false,
      indices: [1],
    });
    expect(allAnswered(questions, answers)).toBe(true);
  });

  test("formats custom and selected answers", () => {
    const text = formatQuestionnaireResult({
      questions,
      cancelled: false,
      answers: [
        {
          id: "q1",
          header: "Scope",
          question: "Which scope?",
          labels: ["Large"],
          wasCustom: false,
          indices: [2],
        },
        {
          id: "q2",
          header: "Tests",
          question: "Which tests?",
          labels: ["both"],
          wasCustom: true,
          indices: [],
        },
      ],
    });
    expect(text).toContain("Scope: 2. Large");
    expect(text).toContain("Tests: user wrote: both");
  });

  test("reports cancellation", () => {
    expect(
      formatQuestionnaireResult({ questions, answers: [], cancelled: true }),
    ).toContain("cancelled");
  });
});
