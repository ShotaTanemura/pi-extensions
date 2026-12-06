import {
  sanitizeInline,
  sanitizeMultiline,
  sliceCodePoints,
} from "./sanitize.ts";

export interface RawQuestionOption {
  label: string;
  description?: string | undefined;
  preview?: string | undefined;
}

export interface RawQuestion {
  question: string;
  header: string;
  options: RawQuestionOption[];
  multiSelect?: boolean;
}

export interface Question extends RawQuestion {
  id: string;
  header: string;
}

export interface Answer {
  id: string;
  header: string;
  question: string;
  labels: string[];
  wasCustom: boolean;
  indices: number[];
}

export interface QuestionnaireResult {
  questions: Question[];
  answers: Answer[];
  cancelled: boolean;
  error?: string;
}

export function truncateHeader(header: string, fallback: string): string {
  const value = sanitizeInline(header, 200);
  return sliceCodePoints(
    value.length > 0 ? value : sanitizeInline(fallback, 200),
    12,
  );
}

export function normalizeQuestions(input: RawQuestion[]): Question[] {
  return input.map((question, index) => ({
    ...question,
    id: `q${index + 1}`,
    header: truncateHeader(question.header, `Q${index + 1}`),
    question: sanitizeMultiline(question.question, 4000),
    options: question.options.map((option) => ({
      label: sanitizeInline(option.label, 500),
      description: option.description
        ? sanitizeMultiline(option.description, 2000)
        : undefined,
      preview: option.preview
        ? sanitizeMultiline(option.preview, 4000)
        : undefined,
    })),
  }));
}

export function toggleIndex(selected: Set<number>, index: number): Set<number> {
  const next = new Set(selected);
  if (next.has(index)) next.delete(index);
  else next.add(index);
  return next;
}

export function toggleMultiSelectEdit(
  answers: Map<string, Answer>,
  selected: Map<string, Set<number>>,
  question: Question,
  index: number,
): void {
  selected.set(
    question.id,
    toggleIndex(selected.get(question.id) ?? new Set<number>(), index),
  );
  answers.delete(question.id);
}

export function selectedLabels(
  question: Question,
  selected: Set<number>,
): string[] {
  return [...selected]
    .sort((a, b) => a - b)
    .map((index) => question.options[index]?.label)
    .filter((label): label is string => Boolean(label));
}

export function parseMultiSelectInput(
  value: string,
  optionCount: number,
): number[] {
  const indices = value
    .slice(0, 1000)
    .split(",")
    .slice(0, 20)
    .map((part) => part.trim())
    .filter((part) => /^\d+$/.test(part))
    .map((part) => Number.parseInt(part, 10) - 1)
    .filter(
      (index) => Number.isInteger(index) && index >= 0 && index < optionCount,
    );
  return [...new Set(indices)].sort((a, b) => a - b);
}

export function allAnswered(
  questions: Question[],
  answers: Map<string, Answer>,
): boolean {
  return questions.every((question) => answers.has(question.id));
}

export function formatQuestionnaireResult(result: QuestionnaireResult): string {
  if (result.error) return `Error: ${result.error}`;
  if (result.cancelled) return "User cancelled the questionnaire.";
  if (result.answers.length === 0) return "No answers were provided.";
  return result.answers
    .map((answer) => {
      const prefix = `${sanitizeInline(answer.header, 200)}: `;
      if (answer.wasCustom)
        return `${prefix}user wrote: ${sanitizeInline(answer.labels.join(", "), 2000)}`;
      const numbered = answer.labels.map((label, index) => {
        const number = answer.indices[index] ?? index + 1;
        return `${number}. ${sanitizeInline(label, 500)}`;
      });
      return `${prefix}${numbered.join(", ")}`;
    })
    .join("\n");
}
