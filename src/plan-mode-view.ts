import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { Key, matchesKey, wrapTextWithAnsi } from "@earendil-works/pi-tui";

export type PlanReviewAction = "execute" | "keep" | "refine" | "cancel";

export interface PlanReviewResult {
  action: PlanReviewAction;
}

export const PLAN_REVIEW_OPTIONS: readonly {
  action: PlanReviewAction;
  label: string;
}[] = [
  { action: "execute", label: "Execute" },
  { action: "keep", label: "Keep planning" },
  { action: "refine", label: "Refine with feedback" },
];

function viewportRows(rows: number): number {
  return Math.max(3, Math.min(20, rows - 10));
}

export async function showPlanReview(
  ctx: ExtensionContext,
  plan: string,
  signal?: AbortSignal,
): Promise<PlanReviewResult> {
  if (signal?.aborted) return { action: "cancel" };

  const result = await ctx.ui.custom<PlanReviewResult | undefined>(
    (tui, theme, keybindings, done) => {
      let selected = 0;
      let scroll = 0;
      let finished = false;
      let cachedLines: string[] | undefined;
      let cachedWidth: number | undefined;

      function finish(action: PlanReviewAction): void {
        if (finished) return;
        finished = true;
        signal?.removeEventListener("abort", onAbort);
        done({ action });
      }

      function onAbort(): void {
        finish("cancel");
      }

      if (signal?.aborted) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });

      function refresh(): void {
        cachedLines = undefined;
        cachedWidth = undefined;
        tui.requestRender();
      }

      function renderPlanLines(width: number): string[] {
        const contentWidth = Math.max(1, width - 4);
        const lines: string[] = [];
        for (const sourceLine of plan.replace(/\r\n?/g, "\n").split("\n")) {
          if (sourceLine.length === 0) {
            lines.push("");
            continue;
          }
          lines.push(...wrapTextWithAnsi(sourceLine, contentWidth));
        }
        return lines;
      }

      function handleInput(data: string): void {
        if (finished) return;
        if (
          keybindings.matches(data, "tui.select.cancel") ||
          matchesKey(data, Key.escape)
        ) {
          finish("cancel");
          return;
        }
        if (
          keybindings.matches(data, "tui.select.confirm") ||
          matchesKey(data, Key.enter) ||
          matchesKey(data, Key.return)
        ) {
          finish(PLAN_REVIEW_OPTIONS[selected]?.action ?? "cancel");
          return;
        }
        if (matchesKey(data, Key.left) || matchesKey(data, Key.shift("tab"))) {
          selected =
            (selected - 1 + PLAN_REVIEW_OPTIONS.length) %
            PLAN_REVIEW_OPTIONS.length;
          refresh();
          return;
        }
        if (matchesKey(data, Key.right) || matchesKey(data, Key.tab)) {
          selected = (selected + 1) % PLAN_REVIEW_OPTIONS.length;
          refresh();
          return;
        }
        const page = Math.max(1, viewportRows(tui.terminal.rows) - 1);
        if (matchesKey(data, Key.up)) {
          scroll = Math.max(0, scroll - 1);
          refresh();
          return;
        }
        if (matchesKey(data, Key.down)) {
          scroll += 1;
          refresh();
          return;
        }
        if (matchesKey(data, Key.pageUp)) {
          scroll = Math.max(0, scroll - page);
          refresh();
          return;
        }
        if (matchesKey(data, Key.pageDown)) {
          scroll += page;
          refresh();
          return;
        }
        if (matchesKey(data, Key.home)) {
          scroll = 0;
          refresh();
          return;
        }
        if (matchesKey(data, Key.end)) {
          scroll = Number.MAX_SAFE_INTEGER;
          refresh();
        }
      }

      function render(width: number): readonly string[] {
        if (cachedLines && cachedWidth === width) return cachedLines;
        const renderWidth = Math.max(1, width);
        const planLines = renderPlanLines(renderWidth);
        const visible = viewportRows(tui.terminal.rows);
        const maxScroll = Math.max(0, planLines.length - visible);
        scroll = Math.max(0, Math.min(scroll, maxScroll));
        const end = Math.min(planLines.length, scroll + visible);
        const lines: string[] = [];

        lines.push(theme.fg("accent", "─".repeat(renderWidth)));
        lines.push(theme.fg("accent", theme.bold("Plan review")));
        if (planLines.length === 0) {
          lines.push(theme.fg("muted", "  (empty plan)"));
        } else {
          for (let index = scroll; index < end; index++) {
            const line = planLines[index];
            if (line !== undefined) lines.push(`  ${theme.fg("text", line)}`);
          }
          if (maxScroll > 0) {
            lines.push(
              theme.fg(
                "dim",
                `  lines ${scroll + 1}-${end} of ${planLines.length}`,
              ),
            );
          }
        }
        lines.push("");
        const options = PLAN_REVIEW_OPTIONS.map((option, index) =>
          index === selected
            ? theme.bg("selectedBg", theme.fg("text", ` ${option.label} `))
            : theme.fg("muted", ` ${option.label} `),
        );
        lines.push(options.join(" "));
        lines.push(
          theme.fg(
            "dim",
            "←/→ select • ↑/↓ scroll • Enter confirm • Esc cancel",
          ),
        );
        lines.push(theme.fg("accent", "─".repeat(renderWidth)));
        cachedLines = lines;
        cachedWidth = width;
        return lines;
      }

      return {
        render,
        invalidate() {
          cachedLines = undefined;
          cachedWidth = undefined;
        },
        handleInput,
      };
    },
    {
      blocked: {
        kind: "question",
        message: "Plan review",
      },
    },
  );

  return result ?? { action: "cancel" };
}
