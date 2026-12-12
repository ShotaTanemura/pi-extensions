import { describe, expect, test } from "bun:test";

import type { AgentDefinition } from "../src/agent-definitions.ts";
import {
  type AgentRunRequest,
  type AgentRunResult,
  emptyUsage,
} from "../src/agent-runner.ts";
import { AgentScheduler, type AgentTask } from "../src/agent-scheduler.ts";

const agent: AgentDefinition = {
  name: "Explore",
  description: "explore",
  systemPrompt: "",
  source: "builtin",
};

function request(name: string): Omit<AgentRunRequest, "signal" | "timeoutMs"> {
  return {
    agentId: `agent-${name}`,
    sessionDir: "/tmp",
    agent: { ...agent, name },
    prompt: "task",
    cwd: "/tmp",
    approve: false,
  };
}

function completed(name: string): AgentRunResult {
  return {
    status: "completed",
    output: name,
    usage: emptyUsage(),
    turns: 1,
    toolCalls: 0,
    durationMs: 1,
  };
}

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("agent scheduler", () => {
  test("bounds concurrency and starts queued work after a slot opens", async () => {
    const started: string[] = [];
    const releases: Array<() => void> = [];
    const finished: string[] = [];
    const scheduler = new AgentScheduler({
      maxConcurrent: 1,
      maxTotal: 2,
      timeoutMs: 1000,
      run: async (req) => {
        started.push(req.agent.name);
        await new Promise<void>((resolve) => releases.push(resolve));
        return completed(req.agent.name);
      },
      onComplete: (task: AgentTask) => finished.push(task.id),
    });

    const first = scheduler.enqueue(request("a"));
    const second = scheduler.enqueue(request("b"));
    if ("error" in first || "error" in second)
      throw new Error("unexpected rejection");
    await tick();
    expect(started).toEqual(["a"]);
    expect(first.status).toBe("running");
    expect(second.status).toBe("queued");

    releases.shift()?.();
    await tick();
    expect(started).toEqual(["a", "b"]);
    expect(finished).toEqual([first.id]);

    releases.shift()?.();
    await tick();
    expect(finished).toEqual([first.id, second.id]);
    expect(scheduler.list()).toEqual([]);
  });

  test("maxTotal applies to live work only", async () => {
    const releases: Array<() => void> = [];
    const scheduler = new AgentScheduler({
      maxConcurrent: 1,
      maxTotal: 1,
      timeoutMs: 1000,
      run: async () => {
        await new Promise<void>((resolve) => releases.push(resolve));
        return completed("x");
      },
      onComplete: () => {},
    });
    const first = scheduler.enqueue(request("a"));
    if ("error" in first) throw new Error("unexpected rejection");
    await tick();
    releases.shift()?.();
    await tick();
    const second = scheduler.enqueue(request("b"));
    expect("error" in second).toBe(false);
  });

  test("killAll settles queued work and notifies once", () => {
    const finished: AgentTask[] = [];
    const scheduler = new AgentScheduler({
      maxConcurrent: 1,
      maxTotal: 2,
      timeoutMs: 1000,
      run: async () => new Promise<AgentRunResult>(() => {}),
      onComplete: (task) => finished.push(task),
    });
    const first = scheduler.enqueue(request("a"));
    const second = scheduler.enqueue(request("b"));
    if ("error" in first || "error" in second)
      throw new Error("unexpected rejection");
    scheduler.killAll();
    expect(second.status).toBe("aborted");
    expect(second.result?.status).toBe("aborted");
    expect(finished.map((task) => task.id)).toEqual([second.id]);
    expect(first.status).toBe("running");
  });

  test("rejects work above maxTotal", () => {
    const scheduler = new AgentScheduler({
      maxConcurrent: 1,
      maxTotal: 1,
      timeoutMs: 1000,
      run: async () => completed("x"),
      onComplete: () => {},
    });
    const first = scheduler.enqueue(request("a"));
    expect("error" in first).toBe(false);
    const second = scheduler.enqueue(request("b"));
    expect("error" in second).toBe(true);
  });

  test("kills queued work without starting it", async () => {
    let started = 0;
    const finished: AgentTask[] = [];
    const scheduler = new AgentScheduler({
      maxConcurrent: 1,
      maxTotal: 2,
      timeoutMs: 1000,
      run: async () => {
        started++;
        return new Promise<AgentRunResult>(() => {});
      },
      onComplete: (task) => finished.push(task),
    });
    const first = scheduler.enqueue(request("a"));
    const second = scheduler.enqueue(request("b"));
    if ("error" in first || "error" in second)
      throw new Error("unexpected rejection");
    await tick();
    expect(scheduler.kill(second.id)).toBe(true);
    expect(second.status).toBe("aborted");
    expect(first.status).toBe("running");
    expect(started).toBe(1);
    const finishedTask = finished[0];
    if (!finishedTask) throw new Error("expected a finished task");
    expect(finishedTask.id).toBe(second.id);
  });
});
