import { describe, expect, it, vi } from "vitest";

import { createPrivacyTransport } from "@/server/observability/transport";
import { createProductionErrorReporter } from "@/server/observability/reporting";
import { registerBrowserErrorReporting } from "@/server/observability/browser";

describe("outbound production diagnostics boundary", () => {
  it("sends only an allowlisted error envelope and strips all family data, attachments, replay and request metadata", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const transport = createPrivacyTransport({
      url: "https://collector.invalid/api/1/envelope/?sentry_key=public",
      runtime: "server",
      fetch: async (url, init) => {
        sent.push({ url: String(url), init: init! });
        return new Response(null, { status: 200 });
      },
    });
    await transport.send([
      { event_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", trace: { user_segment: "private@example.com" }, dsn: "private-dsn" },
      [
        [{ type: "event", filename: "private-name.txt" }, {
          event_id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          message: "Private email private@example.com",
          logentry: { message: "Private note" },
          user: { id: "private-guardian", email: "private@example.com" },
          request: { url: "https://private.example/?token=secret", cookies: "secret", data: { note: "Private note" } },
          breadcrumbs: [{ message: "Private note", data: { input: "private@example.com" } }],
          extra: { child: "Private child", amount: 100, currency: "USD" },
          contexts: { trace: { data: { secret: "token" } } },
          tags: { household: "private-household" },
          exception: { values: [{
            type: "TypeError", value: "private@example.com with Private note",
            stacktrace: { frames: [{ filename: "/private/path", vars: { child: "Private child" } }] },
          }] },
        }],
        [{ type: "attachment", filename: "private.txt" }, new TextEncoder().encode("Private note")],
        [{ type: "replay_event" }, { replay_id: "private" }],
        [{ type: "transaction" }, { transaction: "/private/household" }],
        [{ type: "session" }, { user: "private@example.com" }],
        [{ type: "log" }, { body: "private@example.com" }],
      ],
    ]);
    expect(await transport.flush()).toBe(true);
    expect(sent).toHaveLength(1);
    const lines = (sent[0].init.body as string).split("\n").map((line) => JSON.parse(line));
    expect(lines).toEqual([
      { event_id: expect.stringMatching(/^[a-f0-9]{32}$/) },
      { type: "event" },
      {
        event_id: lines[0].event_id,
        timestamp: expect.any(Number), platform: "javascript", level: "error",
        exception: { values: [{ type: "TypeError", value: "Production error; private details removed." }] },
        tags: { runtime: "server" },
      },
    ]);
    expect(lines[0].event_id).not.toBe("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
    expect(sent[0].init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer", redirect: "error" });
    expect(JSON.stringify(lines)).not.toMatch(/private@example|Private|private-name|private-guardian|private-household|token|secret|\/private|USD/);
  });

  it("reports real production exceptions to the Sentry ingest contract, but makes no development or misconfigured outbound requests", async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const controlledFetch: typeof fetch = async (url, init) => {
      sent.push({ url: String(url), init: init! });
      return new Response(null, { status: 200 });
    };
    const dsn = "https://0123456789abcdef0123456789abcdef@collector.invalid/42";
    const error = new TypeError("Private child, private@example.com, private household note");
    const production = createProductionErrorReporter({
      environment: "production", dsn, runtime: "server", fetch: controlledFetch,
    });
    expect(await production.report(error)).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].url).toBe("https://collector.invalid/api/42/envelope/?sentry_key=0123456789abcdef0123456789abcdef&sentry_version=7");
    expect(JSON.parse((sent[0].init.body as string).split("\n")[2]).exception.values).toEqual([
      { type: "TypeError", value: "Production error; private details removed." },
    ]);
    for (const configuration of [
      { environment: "development", dsn },
      { environment: "test", dsn },
      { environment: "production", dsn: undefined },
      { environment: "production", dsn: "http://0123456789abcdef0123456789abcdef@collector.invalid/42" },
      { environment: "production", dsn: `${dsn}?private=token` },
    ]) {
      const disabled = createProductionErrorReporter({ ...configuration, runtime: "server", fetch: controlledFetch });
      expect(await disabled.report(error)).toBe(false);
    }
    expect(sent).toHaveLength(1);
  });

  it("reports browser error and rejection events only to the first-party categorical endpoint, never during development", async () => {
    const target = new EventTarget();
    const sent: { url: string; init: RequestInit }[] = [];
    const controlledFetch: typeof fetch = async (url, init) => {
      sent.push({ url: String(url), init: init! });
      return new Response(null, { status: 202 });
    };
    const stop = registerBrowserErrorReporting({
      environment: "production", target, fetch: controlledFetch,
    });
    target.dispatchEvent(Object.assign(new Event("error"), {
      error: new TypeError("Private child/private@example.com"), filename: "https://private.example", lineno: 42,
    }));
    target.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason: "Private household note" }));
    await Promise.resolve();
    expect(sent.map(({ url, init }) => ({ url, body: JSON.parse(init.body as string) }))).toEqual([
      { url: "/api/v1/diagnostics", body: { type: "TypeError" } },
      { url: "/api/v1/diagnostics", body: { type: "Error" } },
    ]);
    expect(sent.every(({ init }) => init.credentials === "same-origin")).toBe(true);
    stop();
    const stopDevelopment = registerBrowserErrorReporting({ environment: "development", target, fetch: controlledFetch });
    target.dispatchEvent(Object.assign(new Event("error"), { error: new Error("Private") }));
    await Promise.resolve();
    expect(sent).toHaveLength(2);
    stopDevelopment();
  });

  it("cannot leak a changing exception property through the final outbound allowlist", async () => {
    const sent: string[] = [];
    let reads = 0;
    const transport = createPrivacyTransport({
      url: "https://collector.invalid/api/1/envelope/", runtime: "server",
      fetch: async (_url, init) => { sent.push(init!.body as string); return new Response(null, { status: 200 }); },
    });
    await transport.send([{}, [[{ type: "event" }, {
      exception: { values: [{
        get type() { return ++reads <= 2 ? "TypeError" : "private@example.com"; },
      }] },
    }]]]);
    expect(sent).toHaveLength(1);
    expect(JSON.parse(sent[0].split("\n")[2]).exception.values).toEqual([
      { type: "TypeError", value: "Production error; private details removed." },
    ]);
  });

  it("bounds a stalled diagnostic request so production error handling cannot wait indefinitely", async () => {
    vi.useFakeTimers();
    try {
      let completed = false;
      const reporter = createProductionErrorReporter({
        environment: "production",
        dsn: "https://0123456789abcdef0123456789abcdef@collector.invalid/42",
        runtime: "server",
        fetch: async (_url, init) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("Controlled unavailable collector")));
        }),
      });
      void reporter.report(new Error("Private error")).then(() => { completed = true; });
      await vi.advanceTimersByTimeAsync(3_000);
      expect(completed).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("honors Sentry backpressure without queuing private diagnostics for later delivery", async () => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const reporter = createProductionErrorReporter({
        environment: "production", dsn: "https://0123456789abcdef0123456789abcdef@collector.invalid/42",
        runtime: "server",
        fetch: async (_url, init) => {
          sent.push(init!.body as string);
          return new Response(null, { status: 429, headers: { "retry-after": "60" } });
        },
      });
      expect(await reporter.report(new Error("Private note"))).toBe(false);
      expect(await reporter.report(new Error("Another private note"))).toBe(false);
      expect(sent).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(sent).toHaveLength(1);
      expect(await reporter.report(new Error("A new error"))).toBe(false);
      expect(sent).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("emits only a fixed warning when browser diagnostics fail, without logging exception details or repeated warnings", async () => {
    const warnings: unknown[][] = [];
    const warning = vi.spyOn(console, "warn").mockImplementation((...args) => { warnings.push(args); });
    try {
      for (const controlledFetch of [
        async () => { throw new Error("Private collector failure: private@example.com token"); },
        async () => new Response("Private upstream body", { status: 503 }),
      ]) {
        const target = new EventTarget();
        const stop = registerBrowserErrorReporting({ environment: "production", target, fetch: controlledFetch });
        for (let attempt = 0; attempt < 2; attempt++) {
          target.dispatchEvent(Object.assign(new Event("error"), { error: new Error("Private household note") }));
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
        stop();
      }
      expect(warnings).toEqual([
        ["Production error reporting is unavailable."],
        ["Production error reporting is unavailable."],
      ]);
    } finally {
      warning.mockRestore();
    }
  });

  it("warns once without exception details when the Next production error hook cannot report, but stays quiet in development", async () => {
    const warnings: unknown[][] = [];
    const warning = vi.spyOn(console, "warn").mockImplementation((...args) => { warnings.push(args); });
    try {
      vi.stubEnv("NODE_ENV", "production");
      vi.stubEnv("SENTRY_DSN", "");
      vi.resetModules();
      const production = await import("@/instrumentation");
      await production.onRequestError(new Error("Private child, private@example.com, token"));
      await production.onRequestError(new Error("Another private failure"));
      expect(warnings).toEqual([["Production error reporting is unavailable."]]);
      vi.stubEnv("NODE_ENV", "development");
      vi.resetModules();
      const development = await import("@/instrumentation");
      await development.onRequestError(new Error("Private development error"));
      expect(warnings).toEqual([["Production error reporting is unavailable."]]);
    } finally {
      warning.mockRestore();
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });
});
