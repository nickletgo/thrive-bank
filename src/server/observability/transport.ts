import { privateErrorEvent, type DiagnosticRuntime } from "./privacy";

export function createPrivacyTransport(options: {
  url: string;
  runtime: DiagnosticRuntime;
  fetch?: typeof fetch;
}) {
  const pending = new Set<Promise<{ statusCode: number }>>();
  const sendFetch = options.fetch ?? globalThis.fetch;
  let blockedUntil = 0;
  let endpoint: string | undefined;
  try {
    const url = new URL(options.url);
    if (url.protocol === "https:" && !url.username && !url.password) endpoint = url.toString();
  } catch {
    // An invalid deployment destination disables reporting, never a fallback destination.
  }

  return {
    async send(envelope: unknown) {
      if (!endpoint || pending.size >= 20 || Date.now() < blockedUntil) return { statusCode: 0 };
      let body: string | undefined;
      try {
        if (!Array.isArray(envelope) || !Array.isArray(envelope[1])) return { statusCode: 0 };
        for (const item of envelope[1]) {
          if (!Array.isArray(item) || item[0]?.type !== "event") continue;
          const event = privateErrorEvent(item[1], options.runtime);
          if (!event) continue;
          // No original envelope header, item header, attachment or SDK metadata is forwarded.
          body = [
            JSON.stringify({ event_id: event.event_id }),
            JSON.stringify({ type: "event" }),
            JSON.stringify(event),
          ].join("\n");
          break;
        }
      } catch {
        return { statusCode: 0 };
      }
      if (!body) return { statusCode: 0 };
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2_000);
      const request = Promise.resolve().then(() => sendFetch(endpoint!, {
        method: "POST", body,
        headers: { "content-type": "application/x-sentry-envelope" },
        signal: controller.signal,
        credentials: "omit", referrerPolicy: "no-referrer", redirect: "error", cache: "no-store",
      })).then((response) => {
        if (response.status === 429) {
          const retryAfter = response.headers.get("retry-after");
          const seconds = retryAfter && /^\d+(\.\d+)?$/.test(retryAfter) ? Number(retryAfter) : NaN;
          const until = retryAfter ? Date.parse(retryAfter) : NaN;
          blockedUntil = Number.isFinite(seconds) ? Date.now() + seconds * 1_000
            : Number.isFinite(until) && until > Date.now() ? until : Date.now() + 60_000;
        }
        return { statusCode: response.status };
      }, () => ({ statusCode: 0 }));
      pending.add(request);
      try {
        return await request;
      } finally {
        clearTimeout(timeout);
        pending.delete(request);
      }
    },
    async flush(timeout?: number) {
      const completed = Promise.all([...pending]).then(() => true);
      if (timeout === undefined) return completed;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          completed,
          new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), timeout); }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
