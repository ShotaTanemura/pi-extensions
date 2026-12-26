import { afterEach, describe, expect, jest, test } from "bun:test";
import * as http from "node:http";

import {
  type HostResolver,
  htmlToText,
  isPublicAddress,
  registerWebFetch,
  type Requester,
  requestPinned,
  type WebFetchDetails,
} from "../src/web-fetch.ts";

type ToolResult = {
  content: { type: string; text: string }[];
  details?: WebFetchDetails;
  isError?: boolean;
};

type WebFetchTool = {
  name: string;
  defaultActive?: boolean;
  annotations?: { readOnlyHint?: boolean; openWorldHint?: boolean };
  executionMode?: string;
  execute: (
    id: string,
    params: { url: string; offset?: number },
    signal?: AbortSignal,
    onUpdate?: undefined,
    ctx?: unknown,
  ) => Promise<ToolResult>;
};

const publicResolver: HostResolver = async () => ["93.184.216.34"];

const fetchRequester: Requester = (request) =>
  globalThis.fetch(request.url.toString(), {
    method: "GET",
    redirect: "manual",
    signal: request.signal,
    headers: request.headers,
  });

function loadToolWith(
  resolver: HostResolver | undefined,
  requester: Requester | undefined,
): WebFetchTool {
  let tool: WebFetchTool | undefined;
  registerWebFetch(
    {
      registerTool: (registered: unknown) => {
        tool = registered as WebFetchTool;
      },
    } as never,
    resolver,
    requester,
  );
  if (!tool) throw new Error("WebFetch tool was not registered");
  return tool;
}

function loadTool(
  resolver: HostResolver = publicResolver,
  requester: Requester = fetchRequester,
): WebFetchTool {
  return loadToolWith(resolver, requester);
}

async function callTool(
  tool: WebFetchTool,
  params: { url: string; offset?: number },
  signal?: AbortSignal,
): Promise<ToolResult> {
  const result = await tool.execute(
    "call",
    params,
    signal,
    undefined,
    undefined,
  );
  if (result.isError) {
    expect(result.details?.truncated).toBe(false);
    expect(result.details?.error).toBe(result.content[0]?.text);
  }
  return result;
}

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  jest.useRealTimers();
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

function chunkedResponse(
  chunks: Uint8Array[],
  contentType = "text/plain",
): Response {
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": contentType },
  });
}

function stalledResponse(onPull: () => void): Response {
  const stream = new ReadableStream<Uint8Array>({
    pull() {
      onPull();
      return new Promise<void>(() => {});
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/plain" },
  });
}

function headerValue(init: RequestInit | undefined, name: string): string {
  return new Headers(init?.headers).get(name) ?? "";
}

describe("WebFetch address policy", () => {
  test("classifies public and non-public IPv4 and IPv6 addresses", () => {
    for (const address of [
      "8.8.8.8",
      "1.1.1.1",
      "93.184.216.34",
      "100.63.255.255",
      "100.128.0.0",
      "172.15.255.255",
      "172.32.0.0",
      "2606:4700:4700::1111",
      "2001:4860:4860::8888",
      "::ffff:8.8.8.8",
    ]) {
      expect(isPublicAddress(address)).toBe(true);
    }
    for (const address of [
      "not-an-ip",
      "999.1.1.1",
      "::g",
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.0.1",
      "192.0.2.1",
      "192.88.99.1",
      "192.168.1.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "::ffff:127.0.0.1",
      "::ffff:0:7f00:1",
      "::ffff:10.0.0.1",
      "2001::1",
      "fec0::1",
      "64:ff9b::7f00:1",
      "100::1",
      "2001:db8::1",
      "2002:7f00:1::",
      "3fff::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "ff02::1",
    ]) {
      expect(isPublicAddress(address)).toBe(false);
    }
  });

  test("rejects URLs over the length limit", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    const result = await callTool(loadTool(), {
      url: `https://example.com/${"a".repeat(4096)}`,
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe(
      "WebFetch URL must be at most 4096 characters.",
    );
  });

  test("rejects blank, malformed, non-http, and credential URLs without fetching", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    const tool = loadTool();

    const cases = [
      ["", "WebFetch URL must not be blank."],
      ["not a url", "WebFetch URL is not a valid URL."],
      ["ftp://example.com/file", "WebFetch only supports http and https URLs."],
      [
        "https://user:secret@example.com/path",
        "WebFetch does not support URLs with credentials.",
      ],
    ] as const;
    for (const [url, message] of cases) {
      const result = await callTool(tool, { url });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe(message);
      expect(result.content[0]?.text).not.toContain("secret");
      expect(result.details?.url).not.toContain("secret");
    }
  });

  test("blocks literal loopback, private, link-local, and IPv6 addresses", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    const tool = loadTool();
    for (const url of [
      "http://127.0.0.1/",
      "http://10.0.0.1/",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]/",
      "http://[::ffff:127.0.0.1]/",
      "http://2130706433/",
      "http://0x7f000001/",
      "http://0177.0.0.1/",
    ]) {
      const result = await callTool(tool, { url });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("non-public address");
    }
  });

  test("rejects a hostname when any resolved address is non-public", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    const tool = loadTool(async () => ["93.184.216.34", "127.0.0.1"]);
    const result = await callTool(tool, { url: "https://mixed.test/page" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      "resolves to non-public address 127.0.0.1",
    );

    for (const addresses of [
      ["2606:4700::1111", "fd00::1"],
      ["::ffff:127.0.0.1"],
    ]) {
      const ipv6 = await callTool(
        loadTool(async () => addresses),
        {
          url: "https://mixed.test/page",
        },
      );
      expect(ipv6.isError).toBe(true);
      expect(ipv6.content[0]?.text).toContain("resolves to non-public address");
    }
  });

  test("reports empty and failed DNS lookups without fetching", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    const empty = await callTool(
      loadTool(async () => []),
      {
        url: "https://empty.test/",
      },
    );
    expect(empty.isError).toBe(true);
    expect(empty.content[0]?.text).toContain(
      "Could not resolve host empty.test",
    );

    const failed = await callTool(
      loadTool(async () => {
        throw new Error("lookup failed");
      }),
      { url: "https://dns.test/" },
    );
    expect(failed.isError).toBe(true);
    expect(failed.content[0]?.text).toContain(
      "Could not resolve host dns.test: lookup failed",
    );
  });

  test("fetches public IPv4 and IPv6 literals without DNS resolution", async () => {
    const requests: string[] = [];
    const addresses: Array<readonly string[]> = [];
    mockFetch((url) => {
      requests.push(url);
      return new Response("literal ok", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    });
    let resolverCalls = 0;
    const tool = loadTool(
      async () => {
        resolverCalls++;
        return ["93.184.216.34"];
      },
      (request) => {
        addresses.push(request.addresses);
        return fetchRequester(request);
      },
    );
    for (const url of [
      "http://93.184.216.34/",
      "http://[2606:4700:4700::1111]/",
    ]) {
      const result = await callTool(tool, { url });
      expect(result.isError).toBeUndefined();
      expect(result.content[0]?.text).toContain("literal ok");
    }
    expect(resolverCalls).toBe(0);
    expect(addresses).toEqual([["93.184.216.34"], ["2606:4700:4700::1111"]]);
    expect(requests).toEqual([
      "http://93.184.216.34/",
      "http://[2606:4700:4700::1111]/",
    ]);
  });

  test("default resolver rejects localhost before any requester call", async () => {
    let requesterCalls = 0;
    const tool = loadToolWith(undefined, async () => {
      requesterCalls++;
      throw new Error("requester should not be called");
    });
    const result = await callTool(tool, { url: "http://localhost/" });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toMatch(
      /non-public address (127\.0\.0\.1|::1)/,
    );
    expect(requesterCalls).toBe(0);
  });

  test("passes every resolved address to the requester", async () => {
    mockFetch(
      () =>
        new Response("ok", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    const seen: Array<readonly string[]> = [];
    const tool = loadTool(
      async () => ["93.184.216.34", "8.8.8.8"],
      (request) => {
        seen.push(request.addresses);
        return fetchRequester(request);
      },
    );
    const result = await callTool(tool, { url: "https://pin.test/" });
    expect(result.isError).toBeUndefined();
    expect(seen).toEqual([["93.184.216.34", "8.8.8.8"]]);
  });

  test("times out a hanging DNS lookup", async () => {
    jest.useFakeTimers();
    let notifyResolver: (() => void) | undefined;
    const resolverStarted = new Promise<void>((resolve) => {
      notifyResolver = resolve;
    });
    const tool = loadTool(
      () => {
        notifyResolver?.();
        return new Promise<readonly string[]>(() => {});
      },
      async () => {
        throw new Error("requester should not be called");
      },
    );
    const pending = callTool(tool, { url: "https://slow-dns.test/" });
    await resolverStarted;
    jest.advanceTimersByTime(15_000);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("Timed out after 15 seconds.");
  });

  test("cancels a hanging DNS lookup", async () => {
    let notifyResolver: (() => void) | undefined;
    const resolverStarted = new Promise<void>((resolve) => {
      notifyResolver = resolve;
    });
    const tool = loadTool(
      () => {
        notifyResolver?.();
        return new Promise<readonly string[]>(() => {});
      },
      async () => {
        throw new Error("requester should not be called");
      },
    );
    const controller = new AbortController();
    const pending = callTool(
      tool,
      { url: "https://slow-dns.test/" },
      controller.signal,
    );
    await resolverStarted;
    controller.abort();
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("WebFetch was cancelled.");
  });

  test("registers as lazy, read-only, open-world, and sequential", () => {
    const tool = loadTool();
    expect(tool.name).toBe("WebFetch");
    expect(tool.defaultActive).toBe(false);
    expect(tool.annotations).toEqual({
      readOnlyHint: true,
      openWorldHint: true,
    });
    expect(tool.executionMode).toBe("sequential");
  });
});

describe("WebFetch requester", () => {
  test("pins the validated address and sends only configured headers", async () => {
    const seen: Array<{
      method: string | undefined;
      url: string | undefined;
      headers: http.IncomingHttpHeaders;
    }> = [];
    const server = http.createServer((request, response) => {
      seen.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
      });
      response.setHeader("content-type", "text/plain");
      response.end("ok");
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected a TCP port");
      const response = await requestPinned({
        url: new URL(`http://example.test:${address.port}/path?q=1`),
        addresses: ["127.0.0.1"],
        signal: new AbortController().signal,
        headers: { "User-Agent": "test-agent", Accept: "text/html" },
      });
      expect(response.status).toBe(200);
      expect(await response.text()).toBe("ok");
      const request = seen[0];
      expect(request?.method).toBe("GET");
      expect(request?.url).toBe("/path?q=1");
      expect(request?.headers.host).toBe(`example.test:${address.port}`);
      expect(request?.headers["user-agent"]).toBe("test-agent");
      expect(request?.headers.accept).toBe("text/html");
      expect(request?.headers.cookie).toBeUndefined();
      expect(request?.headers.authorization).toBeUndefined();
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });

  test("surfaces redirects and null-body statuses", async () => {
    const server = http.createServer((request, response) => {
      if (request.url === "/redirect") {
        response.writeHead(302, { location: "/target" });
        response.end();
        return;
      }
      response.writeHead(request.url === "/empty" ? 204 : 304);
      response.end();
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected a TCP port");
      const request = (path: string) =>
        requestPinned({
          url: new URL(`http://example.test:${address.port}${path}`),
          addresses: ["127.0.0.1"],
          signal: new AbortController().signal,
          headers: { "User-Agent": "test-agent", Accept: "text/html" },
        });
      const redirect = await request("/redirect");
      expect(redirect.status).toBe(302);
      expect(redirect.headers.get("location")).toBe("/target");
      await redirect.body?.cancel();
      const empty = await request("/empty");
      expect(empty.status).toBe(204);
      expect(await empty.text()).toBe("");
      const notModified = await request("/not-modified");
      expect(notModified.status).toBe(304);
      expect(await notModified.text()).toBe("");
    } finally {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });

  test("aborts a pending socket when the signal aborts", async () => {
    const server = http.createServer(() => {});
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string")
        throw new Error("Expected a TCP port");
      const controller = new AbortController();
      const pending = requestPinned({
        url: new URL(`http://example.test:${address.port}/`),
        addresses: ["127.0.0.1"],
        signal: controller.signal,
        headers: { "User-Agent": "test-agent", Accept: "text/html" },
      });
      controller.abort();
      let caught: unknown;
      try {
        await pending;
      } catch (error) {
        caught = error;
      }
      expect((caught as { name?: string } | undefined)?.name).toBe(
        "AbortError",
      );
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
  });
});

describe("WebFetch HTML conversion", () => {
  test("preserves structure, resolves links, decodes entities, and drops skipped markup", () => {
    const html = `<!doctype html><html><head><title> My &amp; Page </title><style>.x{color:red}</style><script>alert(1)</script></head><body><!-- note --><h1>Main &lt;Title&gt;</h1><p>Hello&nbsp;world &#x1F600; &amp; <a href="/docs?a=1">Docs</a> and <a href="javascript:alert(1)">bad</a>.</p><ol><li>One</li><li>Two <ul><li>Nested</li></ul></li></ol><pre><code>if (a &lt; b) {
  return 1;
}</code></pre><svg><text>hidden</text></svg><template><p>hidden2</p></template></body></html>`;
    expect(htmlToText(html, "https://example.com/page")).toEqual({
      title: "My & Page",
      text: [
        "# Main <Title>",
        "",
        "Hello world 😀 & [Docs](https://example.com/docs?a=1) and bad.",
        "",
        "1. One",
        "2. Two",
        "  - Nested",
        "",
        "```",
        "if (a < b) {",
        "  return 1;",
        "}",
        "```",
      ].join("\n"),
    });
  });

  test("formats inline code and keeps unknown entities literal", () => {
    expect(
      htmlToText("<p>Use <code>a &lt; b</code> &bogus;</p>", "https://x.test")
        .text,
    ).toBe("Use `a < b` &bogus;");
  });

  test("handles numeric entities and script contents", () => {
    expect(
      htmlToText("<p>&#128; &#0; &#xD800;</p>", "https://x.test").text,
    ).toBe("€ \ufffd \ufffd");
    expect(
      htmlToText('<script>var s="</p>";</script><p>after</p>', "https://x.test")
        .text,
    ).toBe("after");
  });

  test("handles tag-dense and link-dense markup", () => {
    const dense = htmlToText("<p>x</p>".repeat(20_000), "https://x.test");
    expect(dense.text.split("x").length - 1).toBe(20_000);
    const links = htmlToText(
      '<a href="/x">y</a>'.repeat(2_000),
      "https://x.test",
    );
    expect(links.text.split("](https://x.test/x)").length - 1).toBe(2_000);
  });

  test("bounds deep lists and rescans only new anchors", () => {
    const nested = htmlToText(
      `<p>start</p>${"<ul>".repeat(1_000)}<li>x</li>${"</ul>".repeat(1_000)}`,
      "https://x.test",
    );
    expect(nested.text.length).toBeLessThan(200);
    expect(nested.text).toContain("- x");
    const unclosed = htmlToText("<a>x".repeat(20_000), "https://x.test");
    expect(unclosed.text).toBe("x".repeat(20_000));
  });

  test("formats tables, textareas, hr, and definition lists", () => {
    expect(
      htmlToText(
        "<table><tr><td>a</td><td>b</td></tr></table><textarea>x &amp; y</textarea><hr>",
        "https://x.test",
      ).text,
    ).toBe("a b\nx & y\n\n---");
    expect(
      htmlToText("<dl><dt>Term</dt><dd>Definition</dd></dl>", "https://x.test")
        .text,
    ).toBe("Term\nDefinition");
  });

  test("does not throw on malformed or unterminated markup", () => {
    const result = htmlToText(
      '<p>Hello <b>world <a href="/x">link',
      "https://example.com/",
    );
    expect(result.text).toContain("Hello world");
    expect(result.text).toContain("link");
  });

  test("returns an error when HTML yields no readable text", async () => {
    mockFetch(
      () =>
        new Response("<script>only code</script><style>p{}</style>", {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    const result = await callTool(loadTool(), {
      url: "https://example.com/",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      "No readable text was found in the HTML response",
    );
  });
});

describe("WebFetch tool", () => {
  test("fetches HTML with browser-like headers and sanitizes output", async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    mockFetch((url, init) => {
      requests.push({ url, init });
      return new Response(
        "<title>Example</title><p>ok \u001b[31mred\u001b[0m \u202e</p>",
        { status: 200, headers: { "content-type": "text/html" } },
      );
    });
    const result = await callTool(loadTool(), {
      url: "https://example.com/page",
    });
    expect(requests).toHaveLength(1);
    const request = requests[0];
    expect(request?.url).toBe("https://example.com/page");
    expect(headerValue(request?.init, "User-Agent")).toContain("Mozilla/5.0");
    expect(headerValue(request?.init, "User-Agent")).toContain("Chrome/");
    expect(headerValue(request?.init, "Accept")).toContain("text/html");
    expect([...new Headers(request?.init?.headers).keys()].sort()).toEqual([
      "accept",
      "user-agent",
    ]);

    expect(result.isError).toBeUndefined();
    expect(result.details).toMatchObject({
      url: "https://example.com/page",
      finalUrl: "https://example.com/page",
      title: "Example",
      contentType: "text/html",
      offset: 0,
      truncated: false,
    });
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("URL: https://example.com/page");
    expect(text).toContain("Title: Example");
    expect(text).toContain("ok red");
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\u202e");
  });

  test("decodes plain text using the response charset", async () => {
    mockFetch(
      () =>
        new Response(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), {
          status: 200,
          headers: { "content-type": "text/plain; charset=iso-8859-1" },
        }),
    );
    const result = await callTool(loadTool(), {
      url: "https://example.com/plain",
    });
    expect(result.isError).toBeUndefined();
    expect(result.details?.contentType).toBe("text/plain; charset=iso-8859-1");
    expect(result.content[0]?.text).toContain("café");
  });

  test("falls back to UTF-8 for an unknown charset label", async () => {
    mockFetch(
      () =>
        new Response(new TextEncoder().encode("café"), {
          status: 200,
          headers: { "content-type": "text/plain; charset=bogus" },
        }),
    );
    const result = await callTool(loadTool(), {
      url: "https://example.com/plain",
    });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toContain("café");
  });

  test("honors a meta charset when the header omits one", async () => {
    const prefix = new TextEncoder().encode(
      '<meta charset="windows-1252"><p>Price: ',
    );
    const suffix = new TextEncoder().encode("</p>");
    const body = new Uint8Array(prefix.length + 1 + suffix.length);
    body.set(prefix, 0);
    body[prefix.length] = 0x80;
    body.set(suffix, prefix.length + 1);
    mockFetch(
      () =>
        new Response(body, {
          status: 200,
          headers: { "content-type": "text/html" },
        }),
    );
    const result = await callTool(loadTool(), {
      url: "https://example.com/page",
    });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toContain("Price: €");
  });

  test("lets a BOM override the header charset", async () => {
    mockFetch(
      () =>
        new Response(
          new Uint8Array([
            0xff, 0xfe, 0x63, 0x00, 0x61, 0x00, 0x66, 0x00, 0xe9, 0x00,
          ]),
          {
            status: 200,
            headers: { "content-type": "text/plain; charset=iso-8859-1" },
          },
        ),
    );
    const result = await callTool(loadTool(), {
      url: "https://example.com/plain",
    });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]?.text).toContain("café");
  });

  test("passes through JSON and XML text", async () => {
    mockFetch(
      () =>
        new Response('{"ok":true}', {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    const json = await callTool(loadTool(), {
      url: "https://example.com/data.json",
    });
    expect(json.isError).toBeUndefined();
    expect(json.content[0]?.text).toContain('{"ok":true}');

    mockFetch(
      () =>
        new Response("<root><item>1</item></root>", {
          status: 200,
          headers: { "content-type": "application/atom+xml" },
        }),
    );
    const xml = await callTool(loadTool(), {
      url: "https://example.com/feed",
    });
    expect(xml.isError).toBeUndefined();
    expect(xml.content[0]?.text).toContain("<root><item>1</item></root>");
  });

  test("accepts missing Content-Type for text and rejects binary bodies", async () => {
    mockFetch(
      () =>
        new Response(new TextEncoder().encode("plain text"), { status: 200 }),
    );
    const text = await callTool(loadTool(), {
      url: "https://example.com/plain",
    });
    expect(text.isError).toBeUndefined();
    expect(text.content[0]?.text).toContain("plain text");

    mockFetch(
      () => new Response(new Uint8Array([0x00, 0x01, 0x02]), { status: 200 }),
    );
    const binary = await callTool(loadTool(), {
      url: "https://example.com/bin",
    });
    expect(binary.isError).toBe(true);
    expect(binary.content[0]?.text).toContain(
      "Response has no Content-Type and does not look like text",
    );

    mockFetch(
      () =>
        new Response(new TextEncoder().encode("%PDF-1.7\nhello"), {
          status: 200,
        }),
    );
    const pdf = await callTool(loadTool(), {
      url: "https://example.com/document",
    });
    expect(pdf.isError).toBe(true);
    expect(pdf.content[0]?.text).toContain(
      "Response has no Content-Type and does not look like text",
    );
  });

  test("rejects PDF, SVG, and binary content types", async () => {
    const tool = loadTool();
    for (const contentType of [
      "application/pdf",
      "image/svg+xml",
      "application/octet-stream",
    ]) {
      mockFetch(
        () =>
          new Response("not readable", {
            status: 200,
            headers: { "content-type": contentType },
          }),
      );
      const result = await callTool(tool, { url: "https://example.com/file" });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(
        `Unsupported content type ${contentType}`,
      );
    }
  });

  test("rejects binary-looking bodies with text-like content types", async () => {
    const cases: Array<[string, Uint8Array]> = [
      ["text/plain", new TextEncoder().encode("%PDF-1.7\n")],
      ["text/plain", new Uint8Array([0x61, 0x00, 0x62])],
      ["text/html", new Uint8Array([0x00, 0x01])],
    ];
    for (const [contentType, body] of cases) {
      mockFetch(
        () =>
          new Response(body, {
            status: 200,
            headers: { "content-type": contentType },
          }),
      );
      const result = await callTool(loadTool(), {
        url: "https://example.com/file",
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(
        "Response body does not look like text",
      );
    }
  });

  test("concatenates multi-chunk bodies and enforces the cap across chunks", async () => {
    mockFetch(() =>
      chunkedResponse([
        new Uint8Array([0x63, 0x61, 0x66, 0xc3]),
        new Uint8Array([0xa9]),
      ]),
    );
    const text = await callTool(loadTool(), {
      url: "https://example.com/chunks",
    });
    expect(text.isError).toBeUndefined();
    expect(text.content[0]?.text).toContain("café");

    const half = new Uint8Array(1024 * 1024 + 512 * 1024);
    mockFetch(() => chunkedResponse([half, half]));
    const oversized = await callTool(loadTool(), {
      url: "https://example.com/chunks",
    });
    expect(oversized.isError).toBe(true);
    expect(oversized.content[0]?.text).toContain(
      "Response body exceeded 2097152 bytes",
    );
  });

  test("reports empty text responses as errors", async () => {
    mockFetch(
      () =>
        new Response("", {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    const result = await callTool(loadTool(), {
      url: "https://example.com/empty",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      "No readable text was found in the response",
    );
  });

  test("pages text in 50,000-character windows without caching", async () => {
    const requests: string[] = [];
    mockFetch((url) => {
      requests.push(url);
      return new Response("A".repeat(60_000), {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    });
    const tool = loadTool();

    const first = await callTool(tool, { url: "https://example.com/long" });
    expect(first.isError).toBeUndefined();
    expect(first.details).toMatchObject({
      offset: 0,
      totalCharacters: 60_000,
      returnedCharacters: 50_000,
      truncated: true,
      nextOffset: 50_000,
    });
    expect(first.content[0]?.text).toContain(
      "characters 0-49999 of 60000; next offset: 50000",
    );

    const second = await callTool(tool, {
      url: "https://example.com/long",
      offset: 50_000,
    });
    expect(second.isError).toBeUndefined();
    expect(second.details).toMatchObject({
      offset: 50_000,
      totalCharacters: 60_000,
      returnedCharacters: 10_000,
      truncated: false,
    });
    expect(second.details?.nextOffset).toBeUndefined();
    expect(second.content[0]?.text).not.toContain("truncated");

    const end = await callTool(tool, {
      url: "https://example.com/long",
      offset: 60_000,
    });
    expect(end.isError).toBeUndefined();
    expect(end.details).toMatchObject({
      offset: 60_000,
      returnedCharacters: 0,
      truncated: false,
    });
    expect(end.content[0]?.text).toContain(
      "No more content at offset 60000; the page has 60000 characters.",
    );

    const beyond = await callTool(tool, {
      url: "https://example.com/long",
      offset: 70_000,
    });
    expect(beyond.isError).toBeUndefined();
    expect(beyond.content[0]?.text).toContain(
      "No more content at offset 70000; the page has 60000 characters.",
    );
    expect(requests).toHaveLength(4);
  });

  test("pages by code point so emoji are not split", async () => {
    mockFetch(
      () =>
        new Response("😀".repeat(50_001), {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    const tool = loadTool();
    const first = await callTool(tool, { url: "https://example.com/emoji" });
    expect(first.details).toMatchObject({
      totalCharacters: 50_001,
      returnedCharacters: 50_000,
      truncated: true,
      nextOffset: 50_000,
    });
    const second = await callTool(tool, {
      url: "https://example.com/emoji",
      offset: 50_000,
    });
    expect(second.details).toMatchObject({
      returnedCharacters: 1,
      truncated: false,
    });
    expect(second.content[0]?.text).toContain("😀");
  });

  test("rejects invalid offsets without fetching", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    const tool = loadTool();
    for (const offset of [-1, 1.5]) {
      const result = await callTool(tool, {
        url: "https://example.com/",
        offset,
      });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toBe(
        "WebFetch offset must be a nonnegative integer.",
      );
    }
  });

  test("reports a too-large body and non-2xx responses", async () => {
    mockFetch(
      () =>
        new Response("x".repeat(2 * 1024 * 1024), {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    const exact = await callTool(loadTool(), {
      url: "https://example.com/exact",
    });
    expect(exact.isError).toBeUndefined();
    expect(exact.details?.totalCharacters).toBe(2 * 1024 * 1024);

    mockFetch(
      () =>
        new Response("x".repeat(2 * 1024 * 1024 + 1), {
          status: 200,
          headers: { "content-type": "text/plain" },
        }),
    );
    const oversized = await callTool(loadTool(), {
      url: "https://example.com/big",
    });
    expect(oversized.isError).toBe(true);
    expect(oversized.content[0]?.text).toContain(
      "Response body exceeded 2097152 bytes",
    );

    mockFetch(
      () =>
        new Response("secret response body", {
          status: 503,
          headers: { "content-type": "text/plain" },
        }),
    );
    const failed = await callTool(loadTool(), {
      url: "https://example.com/down",
    });
    expect(failed.isError).toBe(true);
    expect(failed.content[0]?.text).toBe(
      "WebFetch failed for https://example.com/down: HTTP 503.",
    );
    expect(failed.content[0]?.text).not.toContain("secret response body");
  });

  test("redacts credentials from network error text", async () => {
    mockFetch(() => {
      throw new TypeError("request to http://user:secret@example.com/x failed");
    });
    const result = await callTool(loadTool(), {
      url: "https://example.com/",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("http://example.com/x");
    expect(result.content[0]?.text).not.toContain("secret");
  });

  test("cancels before and during a request", async () => {
    mockFetch(() => {
      throw new Error("network should not be called");
    });
    const tool = loadTool();
    const preAborted = new AbortController();
    preAborted.abort();
    const pre = await callTool(
      tool,
      { url: "https://example.com/" },
      preAborted.signal,
    );
    expect(pre.isError).toBe(true);
    expect(pre.content[0]?.text).toBe("WebFetch was cancelled.");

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
    const pending = callTool(
      tool,
      { url: "https://example.com/slow" },
      controller.signal,
    );
    await started;
    controller.abort();
    const during = await pending;
    expect(during.isError).toBe(true);
    expect(during.content[0]?.text).toBe("WebFetch was cancelled.");
  });

  test("times out a hanging request", async () => {
    jest.useFakeTimers();
    let notifyStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    let requestSignal: AbortSignal | undefined;
    mockFetch((_url, init) => {
      requestSignal = init?.signal ?? undefined;
      notifyStarted?.();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          "abort",
          () => reject(new DOMException("Aborted", "AbortError")),
          { once: true },
        );
      });
    });
    const pending = callTool(loadTool(), { url: "https://example.com/slow" });
    await started;
    jest.advanceTimersByTime(14_999);
    expect(requestSignal?.aborted).toBe(false);
    jest.advanceTimersByTime(1);
    expect(requestSignal?.aborted).toBe(true);
    const result = await pending;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toBe("Timed out after 15 seconds.");
  });

  test("cancels and times out stalled response bodies", async () => {
    let notifyStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      notifyStarted = resolve;
    });
    mockFetch(() => stalledResponse(() => notifyStarted?.()));
    const controller = new AbortController();
    const pending = callTool(
      loadTool(),
      { url: "https://example.com/stall" },
      controller.signal,
    );
    await started;
    controller.abort();
    const cancelled = await pending;
    expect(cancelled.isError).toBe(true);
    expect(cancelled.content[0]?.text).toBe("WebFetch was cancelled.");

    jest.useFakeTimers();
    let notifyTimeoutStarted: (() => void) | undefined;
    const timeoutStarted = new Promise<void>((resolve) => {
      notifyTimeoutStarted = resolve;
    });
    mockFetch(() => stalledResponse(() => notifyTimeoutStarted?.()));
    const pendingTimeout = callTool(loadTool(), {
      url: "https://example.com/timeout",
    });
    await timeoutStarted;
    jest.advanceTimersByTime(15_000);
    const timedOut = await pendingTimeout;
    expect(timedOut.isError).toBe(true);
    expect(timedOut.content[0]?.text).toBe("Timed out after 15 seconds.");
  });
});

describe("WebFetch redirects", () => {
  test("follows public redirects, reports both URLs, and uses GET on each hop", async () => {
    const requests: Array<{ url: string; init: RequestInit | undefined }> = [];
    mockFetch((url, init) => {
      requests.push({ url, init });
      if (url === "https://example.com/start") {
        return new Response(null, {
          status: 302,
          headers: { location: "https://other.test/final" },
        });
      }
      return new Response("<title>Final</title><p>Done</p>", {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    });
    const result = await callTool(loadTool(), {
      url: "https://example.com/start",
    });
    expect(requests.map((request) => request.url)).toEqual([
      "https://example.com/start",
      "https://other.test/final",
    ]);
    for (const request of requests) {
      expect(headerValue(request.init, "User-Agent")).toContain("Chrome/");
    }
    expect(result.isError).toBeUndefined();
    expect(result.details).toMatchObject({
      url: "https://example.com/start",
      finalUrl: "https://other.test/final",
      title: "Final",
    });
    expect(result.content[0]?.text).toContain("URL: https://other.test/final");
    expect(result.content[0]?.text).toContain(
      "Requested URL: https://example.com/start",
    );
    expect(result.content[0]?.text).toContain("Done");
  });

  test("rejects invalid, missing, credential-bearing, and blocked redirect targets", async () => {
    const cases: Array<[string | undefined, string]> = [
      [undefined, "Redirect response did not include a Location header"],
      ["http://", "Redirect Location is not a valid URL"],
      [
        "ftp://example.com/file",
        "Redirect target is invalid: WebFetch only supports http and https URLs",
      ],
      [
        "https://user:secret@example.com/",
        "Redirect target is invalid: WebFetch does not support URLs with credentials",
      ],
      ["http://127.0.0.1/admin", "non-public address 127.0.0.1"],
    ];
    for (const [location, expected] of cases) {
      let calls = 0;
      mockFetch(() => {
        calls++;
        const headers: Record<string, string> = {};
        if (location !== undefined) headers.location = location;
        return new Response(null, { status: 302, headers });
      });
      const result = await callTool(loadTool(), {
        url: "https://example.com/start",
      });
      expect(result.isError).toBe(true);
      expect(result.details?.url).toBe("https://example.com/start");
      expect(result.content[0]?.text).toContain(expected);
      expect(result.content[0]?.text).not.toContain("secret");
      expect(calls).toBe(1);
    }
  });

  test("revalidates DNS on each redirect hop", async () => {
    let calls = 0;
    mockFetch(() => {
      calls++;
      return new Response(null, {
        status: 302,
        headers: { location: "https://internal.test/" },
      });
    });
    const tool = loadTool(async (hostname) =>
      hostname === "internal.test" ? ["10.0.0.5"] : ["93.184.216.34"],
    );
    const result = await callTool(tool, {
      url: "https://example.com/start",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(
      "resolves to non-public address 10.0.0.5",
    );
    expect(calls).toBe(1);
  });

  test("follows 301, 303, 307, and 308 redirects with relative Location", async () => {
    for (const status of [301, 303, 307, 308]) {
      const seen: string[] = [];
      mockFetch((url) => {
        seen.push(url);
        if (seen.length === 1) {
          return new Response(null, {
            status,
            headers: { location: "/next?x=1" },
          });
        }
        return new Response("ok", {
          status: 200,
          headers: { "content-type": "text/plain" },
        });
      });
      const result = await callTool(loadTool(), {
        url: "https://example.com/start",
      });
      expect(result.isError).toBeUndefined();
      expect(seen).toEqual([
        "https://example.com/start",
        "https://example.com/next?x=1",
      ]);
    }
  });

  test("stops after five redirects", async () => {
    let calls = 0;
    mockFetch(() => {
      calls++;
      return new Response(null, {
        status: 302,
        headers: { location: "/loop" },
      });
    });
    const result = await callTool(loadTool(), {
      url: "https://example.com/start",
    });
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain("Too many redirects (maximum 5)");
    expect(calls).toBe(6);
  });
});
