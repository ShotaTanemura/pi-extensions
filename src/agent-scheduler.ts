import type { AgentRunRequest, AgentRunResult } from "./agent-runner.ts";
import { emptyUsage } from "./agent-runner.ts";

export type AgentTaskStatus =
  "queued" | "running" | "completed" | "failed" | "aborted";

export interface AgentTask {
  id: string;
  request: Omit<AgentRunRequest, "signal" | "timeoutMs">;
  controller: AbortController;
  status: AgentTaskStatus;
  createdAt: number;
  sessionId?: string | undefined;
  startedAt?: number | undefined;
  finishedAt?: number | undefined;
  result?: AgentRunResult | undefined;
}

export interface AgentSchedulerOptions {
  maxConcurrent: number;
  maxTotal: number;
  timeoutMs: number;
  run: (request: AgentRunRequest) => Promise<AgentRunResult>;
  onComplete: (task: AgentTask) => void;
}

function abortedResult(message: string): AgentRunResult {
  return {
    status: "aborted",
    output: message,
    usage: emptyUsage(),
    turns: 0,
    toolCalls: 0,
    durationMs: 0,
    error: message,
  };
}

export class AgentScheduler {
  private readonly tasks = new Map<string, AgentTask>();
  private readonly queue: AgentTask[] = [];
  private active = 0;
  private counter = 0;

  constructor(private readonly options: AgentSchedulerOptions) {}

  enqueue(
    request: Omit<AgentRunRequest, "signal" | "timeoutMs">,
    sessionId?: string,
  ): AgentTask | { error: string } {
    if (this.liveCount() >= this.options.maxTotal) {
      return {
        error: `Too many subagents (${this.options.maxTotal}). Wait for a running agent to finish.`,
      };
    }
    const task: AgentTask = {
      id: `agent-${++this.counter}`,
      request,
      controller: new AbortController(),
      status: "queued",
      createdAt: Date.now(),
      sessionId,
    };
    this.tasks.set(task.id, task);
    this.queue.push(task);
    this.pump();
    return task;
  }

  list(): AgentTask[] {
    return [...this.tasks.values()];
  }

  private liveCount(): number {
    let count = 0;
    for (const task of this.tasks.values()) {
      if (task.status === "queued" || task.status === "running") count++;
    }
    return count;
  }

  private finish(task: AgentTask, result: AgentRunResult): void {
    task.result = result;
    task.status = result.status;
    task.finishedAt = Date.now();
    try {
      this.options.onComplete(task);
    } catch {
      // Completion callbacks must not break scheduler state.
    } finally {
      this.tasks.delete(task.id);
    }
  }

  get(id: string): AgentTask | undefined {
    return this.tasks.get(id);
  }

  kill(id: string): boolean {
    const task = this.tasks.get(id);
    if (!task) return false;
    if (task.status === "queued") {
      const index = this.queue.indexOf(task);
      if (index >= 0) this.queue.splice(index, 1);
      this.finish(task, abortedResult("Subagent was aborted before starting."));
      return true;
    }
    if (task.status === "running") {
      task.controller.abort();
      return true;
    }
    return false;
  }

  killAll(): void {
    const queued = [...this.queue];
    this.queue.length = 0;
    for (const task of queued) {
      this.finish(task, abortedResult("Subagent was aborted before starting."));
    }
    for (const task of this.tasks.values()) {
      if (task.status === "running") task.controller.abort();
    }
  }

  shutdown(): void {
    this.killAll();
  }

  private pump(): void {
    while (this.active < this.options.maxConcurrent && this.queue.length > 0) {
      const task = this.queue.shift();
      if (!task || task.status !== "queued") continue;
      this.active++;
      task.status = "running";
      task.startedAt = Date.now();
      void Promise.resolve()
        .then(() =>
          this.options.run({
            ...task.request,
            signal: task.controller.signal,
            timeoutMs: this.options.timeoutMs,
          }),
        )
        .then((result) => this.finish(task, result))
        .catch((error) =>
          this.finish(task, {
            status: "failed",
            output: "(no output)",
            usage: emptyUsage(),
            turns: 0,
            toolCalls: 0,
            durationMs: Date.now() - (task.startedAt ?? Date.now()),
            error: error instanceof Error ? error.message : String(error),
          }),
        )
        .finally(() => {
          this.active--;
          this.pump();
        });
    }
  }
}
