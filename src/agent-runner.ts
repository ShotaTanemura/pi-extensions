import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import { truncateHead } from "@earendil-works/pi-coding-agent";

import type { AgentDefinition } from "./agent-definitions.ts";
import type { WorktreeInfo } from "./worktree.ts";

const MAX_OUTPUT_BYTES = 50 * 1024;
const MAX_OUTPUT_LINES = 2000;
const MAX_STDERR_BYTES = 8 * 1024;
const MAX_LINE_BYTES = 4 * 1024 * 1024;

export interface AgentRunRequest {
  agentId: string;
  sessionDir: string;
  agent: AgentDefinition;
  prompt: string;
  model?: string | undefined;
  thinkingLevel?: ThinkingLevel | undefined;
  tools?: string[] | undefined;
  noMcp?: boolean | undefined;
  cwd: string;
  worktree?: WorktreeInfo | undefined;
  approve: boolean;
  timeoutMs: number;
  signal?: AbortSignal | undefined;
}

export interface AgentRunResult {
  status: "completed" | "failed" | "aborted";
  output: string;
  usage: Usage;
  provider?: string | undefined;
  model?: string | undefined;
  turns: number;
  toolCalls: number;
  durationMs: number;
  error?: string | undefined;
  stderr?: string | undefined;
  exitCode?: number | null | undefined;
  timedOut?: boolean | undefined;
}

export interface BuiltAgentArgs {
  sessionDir: string;
  sessionId: string;
  model?: string | undefined;
  thinkingLevel?: string | undefined;
  tools?: string[] | undefined;
  noMcp?: boolean | undefined;
  promptPath?: string | undefined;
  approve: boolean;
}

export function emptyUsage(): Usage {
  return {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  };
}

function number(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function addUsage(total: Usage, raw: unknown): void {
  const usage = asRecord(raw);
  if (!usage) return;
  const cost = asRecord(usage.cost);
  total.input += number(usage.input);
  total.output += number(usage.output);
  total.cacheRead += number(usage.cacheRead);
  total.cacheWrite += number(usage.cacheWrite);
  total.cacheWrite1h = (total.cacheWrite1h ?? 0) + number(usage.cacheWrite1h);
  total.reasoning = (total.reasoning ?? 0) + number(usage.reasoning);
  total.totalTokens += number(usage.totalTokens);
  total.cost.input += number(cost?.input);
  total.cost.output += number(cost?.output);
  total.cost.cacheRead += number(cost?.cacheRead);
  total.cost.cacheWrite += number(cost?.cacheWrite);
  total.cost.total += number(cost?.total);
}

export function buildAgentArgs(input: BuiltAgentArgs): string[] {
  // --session-id opens the session if it exists and creates it otherwise, so a first run and a resume share this one argv.
  const args = [
    "--mode",
    "json",
    "-p",
    "--session-dir",
    input.sessionDir,
    "--session-id",
    input.sessionId,
  ];
  if (input.model) args.push("--model", input.model);
  if (input.thinkingLevel) args.push("--thinking", input.thinkingLevel);
  if (input.tools && input.tools.length > 0)
    args.push("--tools", input.tools.join(","));
  else if (input.tools && input.tools.length === 0) args.push("--no-tools");
  if (input.noMcp) args.push("--no-mcp");
  args.push("--exclude-tools", "AskUserQuestion,TodoWrite,Agent,SendMessage");
  args.push(input.approve ? "--approve" : "--no-approve");
  if (input.promptPath) args.push("--append-system-prompt", input.promptPath);
  return args;
}

function getPiInvocation(args: string[]): { command: string; args: string[] } {
  const currentScript = process.argv[1];
  const isBunVirtualScript =
    currentScript !== undefined &&
    (currentScript.startsWith("/$bunfs/root/") ||
      /^[A-Za-z]:[\\/]~BUN[\\/]root[\\/]/.test(currentScript));
  const looksLikePiCli =
    currentScript !== undefined &&
    (currentScript.includes("pi-coding-agent") ||
      currentScript.includes("pi-monorepo") ||
      currentScript.endsWith("/dist/cli.js") ||
      currentScript.endsWith("/dist/bundle/cli.js"));
  if (
    currentScript &&
    !isBunVirtualScript &&
    looksLikePiCli &&
    fs.existsSync(currentScript)
  ) {
    return { command: process.execPath, args: [currentScript, ...args] };
  }
  return { command: "pi", args };
}

async function writePromptToTempFile(
  agentName: string,
  prompt: string,
): Promise<{ dir: string; filePath: string }> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-agent-"));
  const safeName = agentName.replace(/[^\w.-]+/g, "_");
  const filePath = path.join(dir, `prompt-${safeName}.md`);
  try {
    await fs.promises.writeFile(filePath, prompt, {
      encoding: "utf8",
      mode: 0o600,
    });
    return { dir, filePath };
  } catch (error) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

function childEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PI_SUBAGENT: "1" };
  delete env.PI_SESSION_FILE;
  delete env.PI_SESSION_ID;
  return env;
}

function absoluteExtensionPath(value: string): string {
  if (
    value.startsWith("builtin:") ||
    (/^[a-z]+:/i.test(value) && !/^[a-z]:[\\/]/i.test(value))
  )
    return value;
  return path.resolve(process.cwd(), value);
}

function inheritedExtensionArgs(): string[] {
  const args: string[] = [];
  for (let index = 0; index < process.argv.length; index++) {
    const arg = process.argv[index];
    if (!arg) continue;
    if (arg.startsWith("--extension=")) {
      args.push(
        `--extension=${absoluteExtensionPath(arg.slice("--extension=".length))}`,
      );
      continue;
    }
    if (arg !== "-e" && arg !== "--extension") continue;
    const value = process.argv[index + 1];
    if (!value) continue;
    args.push(arg, absoluteExtensionPath(value));
    index++;
  }
  return args;
}

function textOf(raw: unknown): string {
  const message = asRecord(raw);
  if (message?.role !== "assistant" || !Array.isArray(message.content))
    return "";
  return message.content
    .flatMap((part) => {
      const record = asRecord(part);
      return record?.type === "text" && typeof record.text === "string"
        ? [record.text]
        : [];
    })
    .join("\n");
}

export async function runAgentProcess(
  request: AgentRunRequest,
): Promise<AgentRunResult> {
  const started = Date.now();
  const usage = emptyUsage();
  let turns = 0;
  let toolCalls = 0;
  let provider: string | undefined;
  let model = request.model;
  let stderr = "";
  let stopReason: string | undefined;
  let errorMessage: string | undefined;
  const timeout = { fired: false };
  let lastAssistantText = "";

  if (request.signal?.aborted) {
    return {
      status: "aborted",
      output: "Subagent was aborted before starting.",
      usage,
      turns,
      toolCalls,
      durationMs: 0,
      error: "Subagent was aborted before starting.",
    };
  }

  let promptDir: string | undefined;
  let promptPath: string | undefined;
  try {
    if (request.agent.systemPrompt.trim()) {
      const tmp = await writePromptToTempFile(
        request.agent.name,
        request.agent.systemPrompt,
      );
      promptDir = tmp.dir;
      promptPath = tmp.filePath;
    }

    if (request.signal?.aborted) {
      return {
        status: "aborted",
        output: "Subagent was aborted before starting.",
        usage,
        turns,
        toolCalls,
        durationMs: Date.now() - started,
        error: "Subagent was aborted before starting.",
      };
    }

    const args = [
      ...inheritedExtensionArgs(),
      ...buildAgentArgs({
        model: request.model,
        thinkingLevel: request.thinkingLevel,
        tools: request.tools,
        noMcp: request.noMcp,
        promptPath,
        approve: request.approve,
        sessionDir: request.sessionDir,
        sessionId: request.agentId,
      }),
    ];
    const invocation = getPiInvocation(args);

    const controller = new AbortController();
    const onAbort = (): void => {
      controller.abort();
    };
    request.signal?.addEventListener("abort", onAbort, { once: true });
    if (request.signal?.aborted) onAbort();
    const timer =
      request.timeoutMs > 0
        ? setTimeout(() => {
            timeout.fired = true;
            controller.abort();
          }, request.timeoutMs)
        : undefined;

    const outcome = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      spawnError?: Error;
    }>((resolve) => {
      let settled = false;
      let buffer = "";
      let child: ReturnType<typeof spawn>;
      let killTimer: ReturnType<typeof setTimeout> | undefined;

      const finish = (result: {
        code: number | null;
        signal: NodeJS.Signals | null;
        spawnError?: Error;
      }): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (killTimer) clearTimeout(killTimer);
        controller.signal.removeEventListener("abort", abortProcess);
        resolve(result);
      };

      const abortProcess = (): void => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        if (!child.kill("SIGTERM")) return;
        killTimer = setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null)
            child.kill("SIGKILL");
        }, 5000);
      };

      const processLine = (line: string): void => {
        if (!line.trim()) return;
        try {
          const event = asRecord(JSON.parse(line));
          if (event?.type !== "message_end") return;
          const message = asRecord(event.message);
          if (message?.role !== "assistant") return;
          if (!Array.isArray(message.content)) return;
          turns++;
          provider =
            typeof message.provider === "string" ? message.provider : provider;
          model =
            request.model ??
            (typeof message.model === "string" ? message.model : model);
          stopReason =
            typeof message.stopReason === "string"
              ? message.stopReason
              : undefined;
          errorMessage =
            typeof message.errorMessage === "string"
              ? message.errorMessage
              : undefined;
          addUsage(usage, message.usage);
          for (const part of message.content) {
            if (asRecord(part)?.type === "toolCall") toolCalls++;
          }
          const text = textOf(message);
          if (text) lastAssistantText = text;
        } catch {
          // Ignore malformed child events rather than crashing the parent.
        }
      };

      try {
        child = spawn(invocation.command, invocation.args, {
          cwd: request.cwd,
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
          env: childEnvironment(),
        });
      } catch (error) {
        finish({
          code: null,
          signal: null,
          spawnError: error instanceof Error ? error : new Error(String(error)),
        });
        return;
      }

      try {
        child.stdin?.on("error", () => {});
        child.stdin?.end(`Task: ${request.prompt}\n`);
      } catch (error) {
        child.kill("SIGTERM");
        finish({
          code: null,
          signal: null,
          spawnError: error instanceof Error ? error : new Error(String(error)),
        });
        return;
      }

      child.stdout?.setEncoding("utf8");
      child.stdout?.on("data", (data: string) => {
        buffer += data;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) processLine(line);
        if (Buffer.byteLength(buffer, "utf8") > MAX_LINE_BYTES) buffer = "";
      });
      child.stderr?.setEncoding("utf8");
      child.stderr?.on("data", (data: string) => {
        if (stderr.length < MAX_STDERR_BYTES)
          stderr += data.slice(0, MAX_STDERR_BYTES - stderr.length);
      });
      child.on("close", (code, signal) => {
        if (buffer.trim()) processLine(buffer);
        finish({ code, signal });
      });
      child.on("error", (error) =>
        finish({ code: null, signal: null, spawnError: error }),
      );

      if (controller.signal.aborted) abortProcess();
      else
        controller.signal.addEventListener("abort", abortProcess, {
          once: true,
        });
    });

    request.signal?.removeEventListener("abort", onAbort);
    if (timer) clearTimeout(timer);

    const truncatedOutput = truncateHead(lastAssistantText || "(no output)", {
      maxBytes: MAX_OUTPUT_BYTES,
      maxLines: MAX_OUTPUT_LINES,
    });
    const output = truncatedOutput.truncated
      ? `${truncatedOutput.content}\n\n[Output truncated: ${truncatedOutput.totalBytes - truncatedOutput.outputBytes} bytes omitted.]`
      : truncatedOutput.content;

    if (outcome.spawnError) {
      return {
        status: "failed",
        output,
        usage,
        provider,
        model,
        turns,
        toolCalls,
        durationMs: Date.now() - started,
        error: `Failed to spawn subagent: ${outcome.spawnError.message}`,
        stderr: stderr || undefined,
        timedOut: timeout.fired,
      };
    }

    if (request.signal?.aborted || timeout.fired) {
      return {
        status: "aborted",
        output,
        usage,
        provider,
        model,
        turns,
        toolCalls,
        durationMs: Date.now() - started,
        error: timeout.fired ? "Subagent timed out." : "Subagent was aborted.",
        stderr: stderr || undefined,
        timedOut: timeout.fired,
      };
    }

    if (stopReason === "aborted") {
      return {
        status: "aborted",
        output,
        usage,
        provider,
        model,
        turns,
        toolCalls,
        durationMs: Date.now() - started,
        error: "Subagent was aborted.",
        stderr: stderr || undefined,
        exitCode: outcome.code,
      };
    }

    if (outcome.signal) {
      return {
        status: "failed",
        output,
        usage,
        provider,
        model,
        turns,
        toolCalls,
        durationMs: Date.now() - started,
        error: `Subagent terminated by signal ${outcome.signal}`,
        stderr: stderr || undefined,
        exitCode: outcome.code,
      };
    }

    if (
      outcome.code !== 0 ||
      stopReason === "error" ||
      stopReason === "length"
    ) {
      return {
        status: "failed",
        output,
        usage,
        provider,
        model,
        turns,
        toolCalls,
        durationMs: Date.now() - started,
        error:
          stopReason === "length"
            ? "Subagent stopped because it reached the output limit."
            : errorMessage ||
              `Subagent exited with code ${outcome.code ?? "unknown"}`,
        stderr: stderr || undefined,
        exitCode: outcome.code,
      };
    }

    return {
      status: "completed",
      output,
      usage,
      provider,
      model,
      turns,
      toolCalls,
      durationMs: Date.now() - started,
      stderr: stderr || undefined,
      exitCode: outcome.code,
    };
  } catch (error) {
    return {
      status: "failed",
      output: "(no output)",
      usage,
      provider,
      model,
      turns,
      toolCalls,
      durationMs: Date.now() - started,
      error: error instanceof Error ? error.message : String(error),
      stderr: stderr || undefined,
    };
  } finally {
    if (promptDir) {
      try {
        fs.rmSync(promptDir, { recursive: true, force: true });
      } catch {
        // Ignore cleanup failures.
      }
    }
  }
}
