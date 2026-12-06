import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import {
  Editor,
  type EditorTheme,
  Key,
  matchesKey,
  Text,
  visibleWidth,
  wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { Type } from "typebox";

import {
  allAnswered,
  type Answer,
  formatQuestionnaireResult,
  normalizeQuestions,
  parseMultiSelectInput,
  type Question,
  type QuestionnaireResult,
  type RawQuestion,
  selectedLabels,
  toggleMultiSelectEdit,
} from "./question-state.ts";
import { sanitizeInline, sanitizeMultiline } from "./sanitize.ts";

const OptionSchema = Type.Object({
  label: Type.String({
    maxLength: 500,
    description: "Display label for the option",
  }),
  description: Type.Optional(
    Type.String({
      maxLength: 2000,
      description: "What picking this option means",
    }),
  ),
  preview: Type.Optional(
    Type.String({
      maxLength: 4000,
      description: "Concrete preview shown when the option is selected",
    }),
  ),
});

const QuestionSchema = Type.Object({
  question: Type.String({
    maxLength: 4000,
    description: "The question to ask the user, ending in ?",
  }),
  header: Type.String({
    maxLength: 200,
    description: "Short tab label, 12 characters or less",
  }),
  options: Type.Array(OptionSchema, {
    minItems: 2,
    maxItems: 4,
    description: "Two to four concrete options",
  }),
  multiSelect: Type.Optional(
    Type.Boolean({ description: "Allow multiple options to be selected" }),
  ),
});

const AskUserQuestionParams = Type.Object({
  questions: Type.Array(QuestionSchema, {
    minItems: 1,
    maxItems: 4,
    description: "One question object per frontier decision, up to four",
  }),
});

interface RenderOption {
  label: string;
  description?: string | undefined;
  preview?: string | undefined;
  isOther?: boolean | undefined;
}

function errorResult(message: string): {
  content: { type: "text"; text: string }[];
  details: QuestionnaireResult;
  isError: true;
} {
  return {
    content: [{ type: "text", text: message }],
    details: { questions: [], answers: [], cancelled: true, error: message },
    isError: true,
  };
}

function toResult(
  questions: Question[],
  answers: Answer[],
  cancelled: boolean,
): QuestionnaireResult {
  return { questions, answers, cancelled };
}

async function askWithDialogs(
  ctx: ExtensionContext,
  questions: Question[],
  signal?: AbortSignal,
): Promise<QuestionnaireResult> {
  const answers: Answer[] = [];
  for (const question of questions) {
    const title = `${question.header}: ${question.question}`;
    if (question.multiSelect) {
      const hint = question.options
        .map((option, index) => `${index + 1}. ${option.label}`)
        .join("  ");
      const value = await ctx.ui.input(
        `${title}\n${hint}`,
        "comma-separated numbers",
        signal ? { signal } : undefined,
      );
      if (value === undefined) return toResult(questions, answers, true);
      const chosen = parseMultiSelectInput(value, question.options.length);
      if (chosen.length === 0) {
        return {
          ...toResult(questions, answers, true),
          error: "No valid options were selected.",
        };
      }
      answers.push({
        id: question.id,
        header: question.header,
        question: question.question,
        labels: chosen
          .map((index) => question.options[index]?.label)
          .filter((label): label is string => Boolean(label)),
        wasCustom: false,
        indices: chosen.map((index) => index + 1),
      });
      continue;
    }

    const labels = question.options.map(
      (option, index) => `${index + 1}. ${option.label}`,
    );
    const choice = await ctx.ui.select(
      title,
      [...labels, "Type something."],
      signal ? { signal } : undefined,
    );
    if (choice === undefined) return toResult(questions, answers, true);
    if (choice === "Type something.") {
      const typed = await ctx.ui.input(
        title,
        "Your answer",
        signal ? { signal } : undefined,
      );
      if (typed === undefined) return toResult(questions, answers, true);
      answers.push({
        id: question.id,
        header: question.header,
        question: question.question,
        labels: [sanitizeInline(typed, 2000) || "(no response)"],
        wasCustom: true,
        indices: [],
      });
      continue;
    }
    const index = labels.indexOf(choice);
    if (index < 0) {
      return {
        ...toResult(questions, answers, true),
        error: "The dialog returned an unexpected option.",
      };
    }
    answers.push({
      id: question.id,
      header: question.header,
      question: question.question,
      labels: [question.options[index]?.label ?? choice],
      wasCustom: false,
      indices: [index + 1],
    });
  }
  return toResult(questions, answers, false);
}

async function askWithCustomUI(
  ctx: ExtensionContext,
  questions: Question[],
  signal?: AbortSignal,
): Promise<QuestionnaireResult> {
  const isMulti = questions.length > 1;
  const totalTabs = questions.length + 1;

  const result = await ctx.ui.custom<QuestionnaireResult>(
    (tui, theme, keybindings, done) => {
      let currentTab = 0;
      let optionIndex = 0;
      let inputMode = false;
      let inputQuestionId: string | null = null;
      let validation: string | undefined;
      let cachedLines: string[] | undefined;
      let cachedWidth: number | undefined;
      let finished = false;
      const answers = new Map<string, Answer>();
      const selected = new Map<string, Set<number>>();

      const onAbort = (): void =>
        finish(toResult(questions, [...answers.values()], true));

      function finish(result: QuestionnaireResult): void {
        if (finished) return;
        finished = true;
        signal?.removeEventListener("abort", onAbort);
        done(result);
      }

      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });

      const editorTheme: EditorTheme = {
        borderColor: (s) => theme.fg("accent", s),
        selectList: {
          selectedPrefix: (t) => theme.fg("accent", t),
          selectedText: (t) => theme.fg("accent", t),
          description: (t) => theme.fg("muted", t),
          scrollInfo: (t) => theme.fg("dim", t),
          noMatch: (t) => theme.fg("warning", t),
        },
      };
      const editor = new Editor(tui, editorTheme);

      function refresh(): void {
        cachedLines = undefined;
        cachedWidth = undefined;
        tui.requestRender();
      }

      function submit(cancelled: boolean): void {
        finish(toResult(questions, [...answers.values()], cancelled));
      }

      function currentQuestion(): Question | undefined {
        return currentTab < questions.length
          ? questions[currentTab]
          : undefined;
      }

      function currentOptions(): RenderOption[] {
        const question = currentQuestion();
        if (!question) return [];
        return [
          ...question.options,
          { label: "Type something.", isOther: true },
        ];
      }

      function advance(): void {
        validation = undefined;
        if (!isMulti) {
          submit(false);
          return;
        }
        if (currentTab < questions.length - 1) currentTab++;
        else currentTab = questions.length;
        optionIndex = 0;
        refresh();
      }

      function saveAnswer(
        question: Question,
        labels: string[],
        wasCustom: boolean,
        indices: number[],
      ): void {
        answers.set(question.id, {
          id: question.id,
          header: question.header,
          question: question.question,
          labels,
          wasCustom,
          indices,
        });
        if (wasCustom) {
          selected.delete(question.id);
        } else if (question.multiSelect) {
          selected.set(question.id, new Set(indices.map((index) => index - 1)));
        }
      }

      editor.onSubmit = (value) => {
        if (!inputQuestionId) return;
        const question = questions.find(
          (candidate) => candidate.id === inputQuestionId,
        );
        if (!question) return;
        const trimmed = sanitizeInline(value, 2000) || "(no response)";
        saveAnswer(question, [trimmed], true, []);
        inputMode = false;
        inputQuestionId = null;
        editor.setText("");
        advance();
      };

      function handleInput(data: string): void {
        if (inputMode) {
          if (keybindings.matches(data, "tui.select.cancel")) {
            inputMode = false;
            inputQuestionId = null;
            editor.setText("");
            refresh();
            return;
          }
          editor.handleInput(data);
          refresh();
          return;
        }

        if (isMulti) {
          if (matchesKey(data, Key.tab) || matchesKey(data, Key.right)) {
            currentTab = (currentTab + 1) % totalTabs;
            optionIndex = 0;
            validation = undefined;
            refresh();
            return;
          }
          if (
            matchesKey(data, Key.shift("tab")) ||
            matchesKey(data, Key.left)
          ) {
            currentTab = (currentTab - 1 + totalTabs) % totalTabs;
            optionIndex = 0;
            validation = undefined;
            refresh();
            return;
          }
        }

        if (currentTab === questions.length) {
          if (
            keybindings.matches(data, "tui.select.confirm") &&
            allAnswered(questions, answers)
          ) {
            submit(false);
          } else if (keybindings.matches(data, "tui.select.cancel")) {
            submit(true);
          }
          return;
        }

        const question = currentQuestion();
        const options = currentOptions();
        if (!question) return;

        if (keybindings.matches(data, "tui.select.up")) {
          optionIndex = Math.max(0, optionIndex - 1);
          refresh();
          return;
        }
        if (keybindings.matches(data, "tui.select.down")) {
          optionIndex = Math.min(options.length - 1, optionIndex + 1);
          refresh();
          return;
        }

        if (
          question.multiSelect &&
          !options[optionIndex]?.isOther &&
          matchesKey(data, Key.space)
        ) {
          toggleMultiSelectEdit(answers, selected, question, optionIndex);
          refresh();
          return;
        }

        if (keybindings.matches(data, "tui.select.confirm")) {
          const option = options[optionIndex];
          if (!option) return;
          if (option.isOther) {
            inputMode = true;
            inputQuestionId = question.id;
            editor.setText("");
            refresh();
            return;
          }
          if (question.multiSelect) {
            const chosen = new Set<number>(
              selected.get(question.id) ?? new Set<number>(),
            );
            const labels = selectedLabels(question, chosen);
            if (labels.length === 0) {
              validation = "Select at least one option.";
              refresh();
              return;
            }
            saveAnswer(
              question,
              labels,
              false,
              [...chosen].sort((a, b) => a - b).map((index) => index + 1),
            );
          } else {
            saveAnswer(question, [option.label], false, [optionIndex + 1]);
          }
          advance();
          return;
        }

        if (keybindings.matches(data, "tui.select.cancel")) {
          submit(true);
        }
      }

      function render(width: number): string[] {
        if (cachedLines && cachedWidth === width) return cachedLines;
        const lines: string[] = [];
        const renderWidth = Math.max(1, width);

        function addWrapped(text: string): void {
          lines.push(...wrapTextWithAnsi(text, renderWidth));
        }

        function addWrappedWithPrefix(prefix: string, text: string): void {
          const prefixWidth = visibleWidth(prefix);
          if (prefixWidth >= renderWidth) {
            addWrapped(prefix + text);
            return;
          }
          const wrapped = wrapTextWithAnsi(text, renderWidth - prefixWidth);
          const continuation = " ".repeat(prefixWidth);
          for (let i = 0; i < wrapped.length; i++) {
            lines.push(`${i === 0 ? prefix : continuation}${wrapped[i]}`);
          }
        }

        lines.push(theme.fg("accent", "─".repeat(renderWidth)));

        if (isMulti) {
          const tabs: string[] = [];
          for (let i = 0; i < questions.length; i++) {
            const question = questions[i];
            if (!question) continue;
            const active = i === currentTab;
            const answered = answers.has(question.id);
            const box = answered ? "■" : "□";
            const label = ` ${box} ${question.header} `;
            tabs.push(
              active
                ? theme.bg("selectedBg", theme.fg("text", label))
                : theme.fg(answered ? "success" : "muted", label),
            );
          }
          const canSubmit = allAnswered(questions, answers);
          const submitActive = currentTab === questions.length;
          const submitLabel = " ✓ Submit ";
          tabs.push(
            submitActive
              ? theme.bg("selectedBg", theme.fg("text", submitLabel))
              : theme.fg(canSubmit ? "success" : "dim", submitLabel),
          );
          addWrappedWithPrefix(" ", tabs.join(" "));
          lines.push("");
        }

        if (currentTab === questions.length) {
          addWrappedWithPrefix(
            " ",
            theme.fg("accent", theme.bold("Ready to submit")),
          );
          lines.push("");
          for (const question of questions) {
            const answer = answers.get(question.id);
            if (!answer) continue;
            const value = answer.wasCustom
              ? `(wrote) ${answer.labels.join(", ")}`
              : answer.labels.join(", ");
            addWrappedWithPrefix(
              " ",
              theme.fg("muted", `${question.header}: `) +
                theme.fg("text", value),
            );
          }
          lines.push("");
          if (allAnswered(questions, answers)) {
            addWrappedWithPrefix(
              " ",
              theme.fg("success", "Press Enter to submit"),
            );
          } else {
            const missing = questions
              .filter((question) => !answers.has(question.id))
              .map((question) => question.header)
              .join(", ");
            addWrappedWithPrefix(
              " ",
              theme.fg("warning", `Unanswered: ${missing}`),
            );
          }
        } else {
          const question = currentQuestion();
          if (question) {
            addWrappedWithPrefix(
              " ",
              theme.fg("accent", theme.bold(question.header)),
            );
            addWrappedWithPrefix(" ", theme.fg("text", question.question));
            lines.push("");
            const options = currentOptions();
            if (question.multiSelect && !selected.has(question.id)) {
              const answer = answers.get(question.id);
              if (answer)
                selected.set(
                  question.id,
                  new Set(answer.indices.map((index) => index - 1)),
                );
            }
            const chosen = selected.get(question.id) ?? new Set<number>();
            for (let i = 0; i < options.length; i++) {
              const option = options[i];
              if (!option) continue;
              const active = i === optionIndex;
              const isOther = option.isOther === true;
              const prefix = active ? theme.fg("accent", "> ") : "  ";
              const check =
                question.multiSelect && !isOther
                  ? chosen.has(i)
                    ? "[x] "
                    : "[ ] "
                  : "";
              const label = `${i + 1}. ${check}${option.label}${isOther && inputMode ? " ✎" : ""}`;
              const color =
                active || (isOther && inputMode) ? "accent" : "text";
              addWrappedWithPrefix(prefix, theme.fg(color, label));
              if (option.description) {
                addWrappedWithPrefix(
                  "      ",
                  theme.fg("muted", option.description),
                );
              }
              if (active && option.preview) {
                for (const line of option.preview.split("\n")) {
                  addWrappedWithPrefix("      ", theme.fg("dim", line));
                }
              }
            }
            if (validation) {
              lines.push("");
              addWrappedWithPrefix(" ", theme.fg("warning", validation));
            }
            if (inputMode) {
              lines.push("");
              addWrappedWithPrefix(" ", theme.fg("muted", "Your answer:"));
              for (const line of editor.render(Math.max(1, renderWidth - 2))) {
                lines.push(` ${line}`);
              }
            }
          }
        }

        lines.push("");
        if (inputMode) {
          addWrappedWithPrefix(
            " ",
            theme.fg("dim", "Enter to submit • Esc to go back"),
          );
        } else if (isMulti) {
          addWrappedWithPrefix(
            " ",
            theme.fg(
              "dim",
              "Tab/←→ navigate • ↑↓ select • Space toggle • Enter confirm • Esc cancel",
            ),
          );
        } else if (currentQuestion()?.multiSelect) {
          addWrappedWithPrefix(
            " ",
            theme.fg(
              "dim",
              "↑↓ navigate • Space toggle • Enter confirm • Esc cancel",
            ),
          );
        } else {
          addWrappedWithPrefix(
            " ",
            theme.fg("dim", "↑↓ navigate • Enter select • Esc cancel"),
          );
        }
        lines.push(theme.fg("accent", "─".repeat(renderWidth)));

        cachedLines = lines;
        cachedWidth = width;
        return lines;
      }

      return {
        render,
        invalidate: () => {
          cachedLines = undefined;
          cachedWidth = undefined;
        },
        handleInput,
      };
    },
    {
      blocked: {
        kind: "question",
        message: questions[0]?.header ?? "Question",
      },
    },
  );

  return result;
}

export function registerAskUserQuestion(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "AskUserQuestion",
    label: "Ask User Question",
    description:
      "Ask the user one to four questions with concrete options. Use this for frontier decisions that need a product or preference call. The user can pick an option or type a custom answer.",
    promptSnippet: "Ask the user a structured question with 2-4 options",
    promptGuidelines: [
      "Use AskUserQuestion for genuine product or preference decisions; do not ask the user for a fact you can observe yourself.",
      "Ask one question object per frontier decision, at most four per call. Put the recommended option first and end its label with ' (Recommended)'.",
    ],
    parameters: AskUserQuestionParams,
    executionMode: "sequential",
    exposure: "model-only",

    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      if (signal?.aborted) {
        return errorResult("The question was cancelled before it was shown.");
      }
      if (params.questions.length === 0) {
        return errorResult("No questions were provided.");
      }

      const questions = normalizeQuestions(params.questions as RawQuestion[]);
      if (
        questions.some(
          (question) =>
            question.options.length < 2 || question.options.length > 4,
        )
      ) {
        return errorResult("Each question must have between 2 and 4 options.");
      }
      if (
        questions.some(
          (question) =>
            new Set(question.options.map((option) => option.label)).size !==
            question.options.length,
        )
      ) {
        return errorResult("Each question must have unique option labels.");
      }

      try {
        if (ctx.mode === "tui") {
          const result = await askWithCustomUI(ctx, questions, signal);
          return {
            content: [
              { type: "text", text: formatQuestionnaireResult(result) },
            ],
            details: result,
            ...(result.error || result.cancelled ? { isError: true } : {}),
          };
        }

        if (ctx.hasUI) {
          const result = await askWithDialogs(ctx, questions, signal);
          return {
            content: [
              { type: "text", text: formatQuestionnaireResult(result) },
            ],
            details: result,
            ...(result.error || result.cancelled ? { isError: true } : {}),
          };
        }
      } catch (error) {
        return errorResult(
          `AskUserQuestion failed: ${sanitizeInline(error instanceof Error ? error.message : String(error), 2000)}`,
        );
      }

      return errorResult(
        "AskUserQuestion is unavailable in headless mode. Ask the user these questions in plain text instead, then continue once they answer.",
      );
    },

    renderCall(args, theme) {
      const questions = Array.isArray(args.questions) ? args.questions : [];
      const headers = questions
        .map((question: { header?: string }) =>
          sanitizeInline(question.header, 200),
        )
        .filter((header): header is string => Boolean(header))
        .join(", ");
      const count = questions.length;
      return new Text(
        theme.fg("toolTitle", theme.bold("AskUserQuestion ")) +
          theme.fg("accent", `${count} question${count === 1 ? "" : "s"}`) +
          (headers ? theme.fg("dim", ` (${headers})`) : ""),
        0,
        0,
      );
    },

    renderResult(result, _options, theme) {
      const details = result.details as QuestionnaireResult | undefined;
      if (!details) {
        const text = result.content[0];
        return new Text(
          text?.type === "text" ? sanitizeMultiline(text.text, 4000) : "",
          0,
          0,
        );
      }
      if (details.error)
        return new Text(
          theme.fg("error", sanitizeMultiline(details.error, 4000)),
          0,
          0,
        );
      if (details.cancelled)
        return new Text(theme.fg("warning", "Cancelled"), 0, 0);
      const answers = Array.isArray(details.answers) ? details.answers : [];
      const lines = answers.map((answer) => {
        const labels = Array.isArray(answer.labels)
          ? answer.labels.map((label) => sanitizeInline(label, 500))
          : [];
        const value = answer.wasCustom
          ? `${theme.fg("muted", "(wrote) ")}${labels.join(", ")}`
          : labels.join(", ");
        return `${theme.fg("success", "✓ ")}${theme.fg("accent", sanitizeInline(answer.header, 200))}: ${value}`;
      });
      return new Text(lines.join("\n"), 0, 0);
    },
  });
}
