import type { DiagnosticRuntime } from "./privacy";
import { createPrivacyTransport } from "./transport";

export function createProductionErrorReporter(options: {
  environment?: string;
  dsn?: string;
  runtime: DiagnosticRuntime;
  fetch?: typeof fetch;
}) {
  const endpoint = options.environment === "production" ? sentryEndpoint(options.dsn) : undefined;
  const transport = endpoint ? createPrivacyTransport({
    url: endpoint, runtime: options.runtime, fetch: options.fetch,
  }) : undefined;
  return {
    async report(error: unknown) {
      if (!transport) return false;
      try {
        const type = error instanceof Error ? error.name : "Error";
        const response = await transport.send([
          {},
          [[{ type: "event" }, { exception: { values: [{ type }] } }]],
        ]);
        return response.statusCode >= 200 && response.statusCode < 300;
      } catch {
        // Reporting must never disclose the error locally or affect a domain operation.
        return false;
      }
    },
  };
}

function sentryEndpoint(dsn?: string) {
  if (!dsn) return undefined;
  try {
    const url = new URL(dsn);
    if (url.protocol !== "https:" || !/^[a-f0-9]{32}$/i.test(url.username)
      || url.password || url.search || url.hash) return undefined;
    const path = /^(.*)\/([0-9]+)$/.exec(url.pathname);
    if (!path) return undefined;
    const endpoint = new URL(`${path[1]}/api/${path[2]}/envelope/`, url.origin);
    endpoint.searchParams.set("sentry_key", url.username);
    endpoint.searchParams.set("sentry_version", "7");
    return endpoint.toString();
  } catch {
    return undefined;
  }
}
