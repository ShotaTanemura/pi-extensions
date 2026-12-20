import { afterEach, describe, expect, jest, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  buildSearchUrl,
  formatSearchResults,
  parseSearxngResponse,
  registerWebSearch,
  type WebSearchDetails,
} from "../src/web-search.ts";

type ToolResult = {
  content: { type: string; text: string }[];
  details?: WebSearchDetails;
  isError?: boolean;
};

type WebSearchTool = {
  execute: (
    id: string,
    params: { query: string; limit?: number },
    signal?: AbortSignal,
    onUpdate?: undefined,
    ctx?: unknown,
  ) => Promise<ToolResult>;
};

function loadTool(): WebSearchTool {
  let tool: WebSearchTool | undefined;
  registerWebSearch({
    registerTool: (registered: unknown) => {
      tool = registered as WebSearchTool;
    },
  } as never);
  if (!tool) throw new Error("WebSearch tool was not registered");
  return tool;
}

const tool = loadTool();

async function search(
  params: { query: string; limit?: number },
  signal?: AbortSignal,
): Promise<ToolResult> {
  const result = await tool.execute(
    "call",
    params,
    signal,
    undefined,
    undefined,
  );
  if (result.isError)
    expect(result.details?.error).toBe(result.content[0]?.text);
  return result;
}

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

function mockFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): void {
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    return Promise.resolve().then(() => handler(url, init));
  }) as unknown as typeof fetch;
}

function stalledResponse(onPull: () => void): Response {
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      onPull();
      return new Promise<void>(() => {});
    },
  });
  return new Response(stream, { status: 200 });
}

async function withAgentConfig(
  content: string | undefined,
  run: () => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "web-search-"));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  if (content !== undefined)
    writeFileSync(join(dir, "claude-compat.json"), content);
  try {
    await run();
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("WebSearch boundaries", () => {
  test("builds a JSON search URL and drops trailing slashes", () => {
    expect(buildSearchUrl("http://127.0.0.1:8888/", "pi coding agent?")).toBe(
      "http://127.0.0.1:8888/search?format=json&q=pi+coding+agent%3F",
    );
    expect(buildSearchUrl("https://example.test/base///", "x")).toBe(
      "https://example.test/base/search?format=json&q=x",
    );
    expect(buildSearchUrl("http://host/searx/", "x")).toBe(
      "http://host/searx/search?format=json&q=x",
    );
  });

  test("parses results, skips malformed entries, applies the limit, and sanitizes text", () => {
    const payload = {
      results: [
        { title: "First", url: "https://example.com/a", content: "One" },
        { title: "No URL", url: "not a url", content: "skip" },
        { title: "Redirect", url: "http:///go/v1/redirect", content: "skip" },
        null,
        { title: 3, url: "https://example.com/b", content: "skip" },
        { title: "Script", url: "javascript:alert(1)", content: "skip" },
        { title: "FTP", url: "ftp://example.com/file", content: "skip" },
        {
          title: "\x1b[0m",
          url: "https://example.com/empty-title",
          content: "skip",
        },
        {
          title: "Second",
          url: "https://example.com/b",
          content: "Two\r\nlines",
        },
        { title: "Third", url: "https://example.com/c", content: "Three" },
      ],
    };
    expect(parseSearxngResponse(JSON.stringify(payload), 2)).toEqual([
      { title: "First", url: "https://example.com/a", snippet: "One" },
      { title: "Second", url: "https://example.com/b", snippet: "Two\nlines" },
    ]);
    expect(
      parseSearxngResponse(
        JSON.stringify({
          results: [
            {
              title: "\x1b[31mTitle\x1b[0m",
              url: "https://example.com/\u202Epath",
              content: "ok\x07\u202E",
            },
          ],
        }),
        5,
      ),
    ).toEqual([
      { title: "Title", url: "https://example.com/path", snippet: "ok" },
    ]);
  });

  test("rejects invalid JSON and unexpected response shapes", () => {
    expect(() => parseSearxngResponse("not json", 5)).toThrow(
      "SearXNG returned invalid JSON.",
    );
    expect(() => parseSearxngResponse("[]", 5)).toThrow(
      "SearXNG returned an unexpected JSON response.",
    );
    expect(() =>
      parseSearxngResponse(JSON.stringify({ results: "nope" }), 5),
    ).toThrow("SearXNG returned an unexpected JSON response.");
  });

  test("keeps a result with no content and omits its empty snippet line", () => {
    const results = parseSearxngResponse(
      JSON.stringify({
        results: [{ title: "No snippet", url: "https://example.com/c" }],
      }),
      5,
    );
    expect(results).toEqual([
      { title: "No snippet", url: "https://example.com/c", snippet: "" },
    ]);
    expect(formatSearchResults("pi", results)).toBe(
      [
        'Search results for "pi":',
        "1. No snippet",
        "   https://example.com/c",
      ].join("\n"),
    );
  });

  test("formats a numbered list and a zero-result message", () => {
    expect(
      formatSearchResults("pi", [
        { title: "A", url: "https://a.test", snippet: "One" },
        { title: "B", url: "https://b.test", snippet: "Two\nlines" },
      ]),
    ).toBe(
      [
        'Search results for "pi":',
        "1. A",
        "   https://a.test",
        "   One",
        "2. B",
        "   https://b.test",
        "   Two",
        "   lines",
      ].join("\n"),
    );
    expect(formatSearchResults("pi", [])).toBe('No search results for "pi".');
    const sanitized = formatSearchResults("pi", [
      {
        title: "\x1b[31mTitle\x1b[0m",
        url: "https://x.test",
        snippet: "Body\x07\u202E",
      },
    ]);
    expect(sanitized).not.toContain("\x1b");
    expect(sanitized).toContain("Title");
    const crlf = formatSearchResults("pi", [
      {
        title: "CRLF",
        url: "https://crlf.test",
        snippet: "Two\r\nlines\rthree",
      },
    ]);
    expect(crlf).toBe(
      [
        'Search results for "pi":',
        "1. CRLF",
        "   https://crlf.test",
        "   Two",
        "   lines",
        "   three",
      ].join("\n"),
    );
    expect(crlf).not.toContain("\r");
  });
});

describe("WebSearch tool", () => {
  test("uses searxng.url from config, ignores a trailing slash, and returns limited results", async () => {
    await withAgentConfig(
      JSON.stringify({ searxng: { url: "http://searx.test:9999/" } }),
      async () => {
        let requested = "";
        mockFetch((url) => {
          requested = url;
          return new Response(
            JSON.stringify({
              results: [
                {
                  title: "One",
                  url: "https://example.com/1",
                  content: "first",
                },
                {
                  title: "Two",
                  url: "https://example.com/2",
                  content: "second",
                },
                {
                  title: "Three",
                  url: "https://example.com/3",
                  content: "third",
                },
              ],
            }),
            { status: 200 },
          );
        });
        const result = await search({ query: "  pi agent  ", limit: 2 });
        expect(requested).toBe(
          "http://searx.test:9999/search?format=json&q=pi+agent",
        );
        expect(result.isError).toBeUndefined();
        expect(result.details).toEqual({
          query: "pi agent",
          results: [
            { title: "One", url: "https://example.com/1", snippet: "first" },
            { title: "Two", url: "https://example.com/2", snippet: "second" },
          ],
        });
        expect(result.content[0]?.text).toBe(
          [
            'Search results for "pi agent":',
            "1. One",
            "   https://example.com/1",
            "   first",
            "2. Two",
            "   https://example.com/2",
            "   second",
          ].join("\n"),
        );
      },
    );
  });

  test("defaults to the local SearXNG URL and returns a normal zero-result message", async () => {
    await withAgentConfig(undefined, async () => {
      let requested = "";
      mockFetch((url) => {
        requested = url;
        return new Response(JSON.stringify({ results: [] }), { status: 200 });
      });
      const result = await search({ query: "nothing" });
      expect(requested).toBe(
        "http://127.0.0.1:8888/search?format=json&q=nothing",
      );
      expect(result.isError).toBeUndefined();
      expect(result.details).toEqual({ query: "nothing", results: [] });
      expect(result.content[0]?.text).toBe('No search results for "nothing".');
    });
  });

  test("defaults limit to 5 through the tool", async () => {
    await withAgentConfig(undefined, async () => {
      const results = Array.from({ length: 7 }, (_, index) => ({
        title: `R${index + 1}`,
        url: `https://example.com/${index + 1}`,
        content: `snippet ${index + 1}`,
      }));
      mockFetch(
        () => new Response(JSON.stringify({ results }), { status: 200 }),
      );
      const result = await search({ query: "pi" });
      expect(result.isError).toBeUndefined();
      expect(result.details?.results.map((entry) => entry.title)).toEqual([
        "R1",
        "R2",
        "R3",
        "R4",
        "R5",
      ]);
      expect(result.content[0]?.text).toContain("5. R5");
      expect(result.content[0]?.text).not.toContain("6. R6");
    });
  });

  test("accepts limit boundaries 1 and 10", async () => {
    await withAgentConfig(undefined, async () => {
      mockFetch(
        () => new Response(JSON.stringify({ results: [] }), { status: 200 }),
      );
      for (const limit of [1, 10]) {
        const result = await search({ query: "pi", limit });
        expect(result.isError).toBeUndefined();
      }
    });
  });

  test("returns a config error instead of falling back to the default", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    await withAgentConfig(
      JSON.stringify({ searxng: { url: "ftp://x" } }),
      async () => {
        const result = await search({ query: "pi" });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch config error: searxng.url must be an http(s) base URL.",
        );
      },
    );
    await withAgentConfig(
      '{"searxng":{"url":"http://user:secret@host"}',
      async () => {
        const result = await search({ query: "pi" });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch config error: claude-compat.json is not valid JSON.",
        );
        expect(result.content[0]?.text).not.toContain("secret");
      },
    );
    await withAgentConfig(
      JSON.stringify({ searxng: { url: "http://user:pa/ss@host:9999" } }),
      async () => {
        const result = await search({ query: "pi" });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch config error: searxng.url must be an http(s) base URL.",
        );
        expect(result.content[0]?.text).not.toContain("pa/ss");
      },
    );
  });

  test("returns a config error when claude-compat.json cannot be read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "web-search-"));
    const previous = process.env.PI_CODING_AGENT_DIR;
    process.env.PI_CODING_AGENT_DIR = dir;
    const config = join(dir, "claude-compat.json");
    mkdirSync(config);
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    try {
      const result = await search({ query: "pi" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toStartWith(
        `WebSearch config error: Could not read ${config}`,
      );
    } finally {
      if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
      else process.env.PI_CODING_AGENT_DIR = previous;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("ignores non-search config problems and reports a malformed searxng section", async () => {
    await withAgentConfig(
      JSON.stringify({
        models: { bogus: "x" },
        searxng: { url: "http://searx.test:9999" },
      }),
      async () => {
        let requested = "";
        mockFetch((url) => {
          requested = url;
          return new Response(JSON.stringify({ results: [] }), {
            status: 200,
          });
        });
        const result = await search({ query: "pi" });
        expect(result.isError).toBeUndefined();
        expect(requested).toBe(
          "http://searx.test:9999/search?format=json&q=pi",
        );
      },
    );
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    await withAgentConfig(
      JSON.stringify({ searxng: ["http://x"] }),
      async () => {
        const result = await search({ query: "pi" });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch config error: searxng must be an object.",
        );
      },
    );
  });

  test("rejects a blank query and out-of-range limits without fetching", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    for (const query of ["", "   "]) {
      const blank = await search({ query });
      expect(blank.isError).toBe(true);
      expect(blank.content[0]?.text).toBe("WebSearch query must not be blank.");
    }
    for (const limit of [0, 11, 1.5]) {
      const result = await search({ query: "pi", limit });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe(
        "WebSearch limit must be an integer from 1 to 10.",
      );
    }
  });

  test("reports non-2xx responses with the configured URL and config hint", async () => {
    await withAgentConfig(
      JSON.stringify({ searxng: { url: "http://searx.test:9999" } }),
      async () => {
        mockFetch(() => new Response("nope", { status: 503 }));
        const result = await search({ query: "pi" });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch failed for http://searx.test:9999: SearXNG returned HTTP 503. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.",
        );
        expect(result.details?.error).toBe(result.content[0]?.text);
      },
    );
  });

  test("reports invalid JSON with the configured URL and config hint", async () => {
    await withAgentConfig(
      JSON.stringify({ searxng: { url: "http://searx.test:9999" } }),
      async () => {
        mockFetch(() => new Response("not json", { status: 200 }));
        const result = await search({ query: "pi" });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch failed for http://searx.test:9999: SearXNG returned invalid JSON. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.",
        );
      },
    );
  });

  test("reports an unexpected response shape with the configured URL", async () => {
    await withAgentConfig(
      JSON.stringify({ searxng: { url: "http://searx.test:9999" } }),
      async () => {
        mockFetch(
          () =>
            new Response(JSON.stringify({ results: "nope" }), {
              status: 200,
            }),
        );
        const result = await search({ query: "pi" });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch failed for http://searx.test:9999: SearXNG returned an unexpected JSON response. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.",
        );
      },
    );
  });

  test("reports an unreachable server with the configured URL and config hint", async () => {
    await withAgentConfig(
      JSON.stringify({ searxng: { url: "http://searx.test:9999" } }),
      async () => {
        mockFetch(() => {
          throw new TypeError("connect ECONNREFUSED");
        });
        const result = await search({ query: "pi" });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch failed for http://searx.test:9999: Could not reach SearXNG: connect ECONNREFUSED. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.",
        );
      },
    );
  });

  test("redacts credentials from the URL in failure messages", async () => {
    await withAgentConfig(
      JSON.stringify({
        searxng: { url: "http://user:secret@searx.test:9999" },
      }),
      async () => {
        mockFetch(() => new Response("nope", { status: 401 }));
        const result = await search({ query: "pi" });
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch failed for http://searx.test:9999: SearXNG returned HTTP 401. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.",
        );
        expect(result.content[0]?.text).not.toContain("secret");
      },
    );
  });

  test("redacts credentials from network error text", async () => {
    await withAgentConfig(undefined, async () => {
      mockFetch(() => {
        throw new TypeError("request to http://user:secret@searx.test failed");
      });
      const result = await search({ query: "pi" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe(
        "WebSearch failed for http://127.0.0.1:8888: Could not reach SearXNG: request to http://searx.test failed. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.",
      );
      expect(result.content[0]?.text).not.toContain("secret");
    });
  });

  test("cancels when the execute signal is already aborted", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    const controller = new AbortController();
    controller.abort();
    const result = await search({ query: "pi" }, controller.signal);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("WebSearch was cancelled.");
  });

  test("cancels when the execute signal aborts during the request", async () => {
    await withAgentConfig(undefined, async () => {
      let notifyStarted: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      mockFetch((_url, init) => {
        notifyStarted?.();
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener(
            "abort",
            () => reject(new DOMException("Aborted", "AbortError")),
            { once: true },
          );
        });
      });
      const controller = new AbortController();
      const pending = search({ query: "pi" }, controller.signal);
      await started;
      controller.abort();
      const result = await pending;
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe("WebSearch was cancelled.");
    });
  });

  test("rejects a response over the byte cap", async () => {
    await withAgentConfig(undefined, async () => {
      mockFetch(
        () => new Response("x".repeat(1024 * 1024 + 1), { status: 200 }),
      );
      const result = await search({ query: "pi" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe(
        "WebSearch failed for http://127.0.0.1:8888: SearXNG response exceeded 1048576 bytes. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.",
      );
    });
  });

  test("cancels when the response body stalls", async () => {
    await withAgentConfig(undefined, async () => {
      let notifyStarted: (() => void) | undefined;
      const started = new Promise<void>((resolve) => {
        notifyStarted = resolve;
      });
      mockFetch(() => stalledResponse(() => notifyStarted?.()));
      const controller = new AbortController();
      const pending = search({ query: "pi" }, controller.signal);
      await started;
      controller.abort();
      const result = await pending;
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe("WebSearch was cancelled.");
    });
  });

  test("reports a timeout when the response body stalls", async () => {
    jest.useFakeTimers();
    try {
      await withAgentConfig(undefined, async () => {
        let notifyStarted: (() => void) | undefined;
        const started = new Promise<void>((resolve) => {
          notifyStarted = resolve;
        });
        mockFetch(() => stalledResponse(() => notifyStarted?.()));
        const pending = search({ query: "pi" });
        await started;
        jest.advanceTimersByTime(10_000);
        const result = await pending;
        expect(result.isError).toBe(true);
        expect(result.content[0]?.text).toBe(
          "WebSearch failed for http://127.0.0.1:8888: Timed out after 10 seconds. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.",
        );
      });
    } finally {
      jest.useRealTimers();
    }
  });

  test("reports a timeout when the request hangs", async () => {
    jest.useFakeTimers();
    try {
      await withAgentConfig(
        JSON.stringify({ searxng: { url: "http://searx.test:9999" } }),
        async () => {
          let notifyStarted: (() => void) | undefined;
          const started = new Promise<void>((resolve) => {
            notifyStarted = resolve;
          });
          mockFetch((_url, init) => {
            notifyStarted?.();
            return new Promise<Response>((_resolve, reject) => {
              init?.signal?.addEventListener(
                "abort",
                () => reject(new DOMException("Aborted", "AbortError")),
                { once: true },
              );
            });
          });
          const pending = search({ query: "pi" });
          await started;
          jest.advanceTimersByTime(10_000);
          const result = await pending;
          expect(result.isError).toBe(true);
          expect(result.content[0]?.text).toBe(
            "WebSearch failed for http://searx.test:9999: Timed out after 10 seconds. Check searxng.url in claude-compat.json and that SearXNG's JSON format is enabled.",
          );
        },
      );
    } finally {
      jest.useRealTimers();
    }
  });
});
