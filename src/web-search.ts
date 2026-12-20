import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

import { type CompatConfig, loadCompatConfig } from "./model-roles.ts";
import { sanitizeInline, sanitizeMultiline } from "./sanitize.ts";

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebSearchDetails {
  query: string;
  results: WebSearchResult[];
  error?: string;
}

const DEFAULT_BASE_URL = "http://127.0.0.1:8888";
const DEFAULT_LIMIT = 5;
const MIN_LIMIT = 1;
const MAX_LIMIT = 10;
const SEARCH_TIMEOUT_MS = 10_000;

const WebSearchParams = Type.Object({
  query: Type.String({
    maxLength: 2000,
    description: "Search query",
  }),
  limit: Type.Optional(
    Type.Integer({
      minimum: MIN_LIMIT,
      maximum: MAX_LIMIT,
      default: DEFAULT_LIMIT,
      description: "Maximum number of results to return (1-10, default 5)",
    }),
  ),
});

function searxngBaseUrl(config: CompatConfig): string {
  return config.searxng?.url ?? DEFAULT_BASE_URL;
}

export function buildSearchUrl(baseUrl: string, query: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  const params = new URLSearchParams({ format: "json", q: query });
  return `${base}/search?${params.toString()}`;
}

function isHttpUrl(value: string): boolean {
  if (!/^https?:\/\/[^/?#\s]+/i.test(value)) return false;
  try {
    const parsed = new URL(value);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

function parseSearxngResult(value: unknown): WebSearchResult | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const entry = value as Record<string, unknown>;
  if (typeof entry.title !== "string" || typeof entry.url !== "string")
    return undefined;
  const title = sanitizeInline(entry.title, 500);
  const url = sanitizeInline(entry.url, 2000);
  if (!title || !isHttpUrl(url)) return undefined;
  const snippet =
    typeof entry.content === "string"
      ? sanitizeMultiline(entry.content, 2000).trim()
      : "";
  return { title, url, snippet };
}

export function parseSearxngResponse(
  raw: string,
  limit: number,
): WebSearchResult[] {
  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error("SearXNG returned invalid JSON.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload))
    throw new Error("SearXNG returned an unexpected JSON response.");
  const entries = (payload as Record<string, unknown>).results;
  if (!Array.isArray(entries))
    throw new Error("SearXNG returned an unexpected JSON response.");
  const results: WebSearchResult[] = [];
  for (const entry of entries) {
    if (results.length >= limit) break;
    const result = parseSearxngResult(entry);
    if (result) results.push(result);
  }
  return results;
}

export function formatSearchResults(
  query: string,
  results: WebSearchResult[],
): string {
  const safeQuery = sanitizeInline(query, 500);
  if (results.length === 0) return `No search results for "${safeQuery}".`;
  const lines = [`Search results for "${safeQuery}":`];
  results.forEach((result, index) => {
    const title = sanitizeInline(result.title, 500);
    const url = sanitizeInline(result.url, 2000);
    const snippet = sanitizeMultiline(result.snippet, 2000).trim();
    lines.push(`${index + 1}. ${title}`, `   ${url}`);
    for (const line of snippet.split("\n")) {
      if (line.length > 0) lines.push(`   ${line}`);
    }
  });
  return lines.join("\n");
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/[.\s]+$/, "");
}

function failureMessage(baseUrl: string, reason: string): string {
  const url = sanitizeInline(baseUrl, 500);
  const detail = sanitizeInline(reason, 1000).replace(/[.\s]+$/, "");
  return `WebSearch failed for ${url}: ${detail}. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.`;
}

type SearchFetchResult =
  | { kind: "ok"; body: string }
  | { kind: "cancelled" }
  | { kind: "error"; reason: string };

async function requestSearch(
  requestUrl: string,
  signal: AbortSignal | undefined,
): Promise<SearchFetchResult> {
  if (signal?.aborted) return { kind: "cancelled" };
  const request = new AbortController();
  const timer = setTimeout(() => request.abort(), SEARCH_TIMEOUT_MS);
  const forwardAbort = () => request.abort();
  signal?.addEventListener("abort", forwardAbort, { once: true });
  try {
    const response = await fetch(requestUrl, {
      signal: request.signal,
      headers: { Accept: "application/json" },
    });
    if (!response.ok)
      return {
        kind: "error",
        reason: `SearXNG returned HTTP ${response.status}.`,
      };
    const body = await response.text();
    return { kind: "ok", body };
  } catch (error) {
    if (signal?.aborted) return { kind: "cancelled" };
    if (request.signal.aborted)
      return {
        kind: "error",
        reason: `Timed out after ${SEARCH_TIMEOUT_MS / 1000} seconds.`,
      };
    return {
      kind: "error",
      reason: `Could not reach SearXNG: ${errorMessage(error)}.`,
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", forwardAbort);
  }
}

function errorResult(
  query: string,
  message: string,
): {
  content: { type: "text"; text: string }[];
  details: WebSearchDetails;
  isError: true;
} {
  const error = sanitizeInline(message, 2000);
  return {
    content: [{ type: "text", text: error }],
    details: { query, results: [], error },
    isError: true,
  };
}

export function registerWebSearch(pi: ExtensionAPI): void {
  pi.registerTool({
    name: "WebSearch",
    defaultActive: false,
    label: "WebSearch",
    description:
      "Search the web through the local SearXNG instance and return titles, URLs, and snippets.",
    promptSnippet: "Search the web through the local SearXNG instance",
    promptGuidelines: [
      "Use WebSearch for current information from the web; keep the query specific and use limit (1-10, default 5) to control how many results come back.",
    ],
    parameters: WebSearchParams,
    executionMode: "sequential",

    async execute(_toolCallId, params, signal, _onUpdate, _ctx) {
      const query = sanitizeInline(params.query, 2000);
      if (!query) return errorResult("", "WebSearch query must not be blank.");
      const limit = params.limit === undefined ? DEFAULT_LIMIT : params.limit;
      if (!Number.isInteger(limit) || limit < MIN_LIMIT || limit > MAX_LIMIT)
        return errorResult(
          query,
          `WebSearch limit must be an integer from ${MIN_LIMIT} to ${MAX_LIMIT}.`,
        );
      if (signal?.aborted)
        return errorResult(query, "WebSearch was cancelled.");

      const baseUrl = searxngBaseUrl(loadCompatConfig().config);
      const outcome = await requestSearch(
        buildSearchUrl(baseUrl, query),
        signal,
      );
      if (outcome.kind === "cancelled")
        return errorResult(query, "WebSearch was cancelled.");
      if (outcome.kind === "error")
        return errorResult(query, failureMessage(baseUrl, outcome.reason));

      let results: WebSearchResult[];
      try {
        results = parseSearxngResponse(outcome.body, limit);
      } catch (error) {
        return errorResult(query, failureMessage(baseUrl, errorMessage(error)));
      }
      const details: WebSearchDetails = { query, results };
      return {
        content: [{ type: "text", text: formatSearchResults(query, results) }],
        details,
      };
    },

    renderCall(args, theme) {
      const limit =
        args.limit === undefined
          ? ""
          : theme.fg("dim", ` · limit ${args.limit}`);
      return new Text(
        theme.fg("toolTitle", theme.bold("WebSearch ")) +
          theme.fg("accent", sanitizeInline(args.query, 200)) +
          limit,
        0,
        0,
      );
    },

    renderResult(result, { expanded }, theme) {
      const details = result.details as WebSearchDetails | undefined;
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
          theme.fg("error", sanitizeInline(details.error, 2000)),
          0,
          0,
        );
      const query = sanitizeInline(details.query, 200);
      if (details.results.length === 0)
        return new Text(theme.fg("dim", `No results for ${query}`), 0, 0);
      const count = details.results.length;
      const header =
        theme.fg("success", `✓ ${count} result${count === 1 ? "" : "s"}`) +
        theme.fg("dim", ` · ${query}`);
      const shown = expanded ? details.results : details.results.slice(0, 5);
      const lines = [header];
      shown.forEach((result, index) => {
        lines.push(
          `${theme.fg("muted", `${index + 1}. `)}${theme.fg("text", sanitizeInline(result.title, 500))}`,
          `   ${theme.fg("dim", sanitizeInline(result.url, 2000))}`,
        );
        if (expanded) {
          const snippet = sanitizeMultiline(result.snippet, 2000).trim();
          for (const line of snippet.split("\n"))
            if (line.length > 0) lines.push(`   ${theme.fg("muted", line)}`);
        }
      });
      if (!expanded && details.results.length > shown.length)
        lines.push(
          theme.fg("dim", `... ${details.results.length - shown.length} more`),
        );
      return new Text(lines.join("\n"), 0, 0);
    },
  });
}
