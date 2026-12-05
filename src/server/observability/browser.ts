import { createUnavailableWarning } from "./warning";

const errorTypes = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError"]);

export function registerBrowserErrorReporting(options: {
  environment?: string;
  target: EventTarget;
  fetch?: typeof fetch;
}) {
  if (options.environment !== "production") return () => {};
  const sendFetch = options.fetch ?? globalThis.fetch;
  const warnUnavailable = createUnavailableWarning();
  let remaining = 20;
  let windowStartedAt = Date.now();
  function report(error: unknown) {
    if (Date.now() - windowStartedAt >= 60_000) {
      remaining = 20;
      windowStartedAt = Date.now();
    }
    if (remaining <= 0) return;
    remaining--;
    try {
      const reportedType = error instanceof Error ? error.name : "Error";
      const type = errorTypes.has(reportedType) ? reportedType : "Error";
      void sendFetch("/api/v1/diagnostics", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ type }), credentials: "same-origin", cache: "no-store",
        referrerPolicy: "no-referrer",
      }).then((response) => {
        if (!response.ok) warnUnavailable();
      }).catch(() => warnUnavailable());
    } catch {
      warnUnavailable();
    }
  }
  const onError = (event: Event) => report((event as ErrorEvent).error);
  const onRejection = (event: Event) => report((event as PromiseRejectionEvent).reason);
  options.target.addEventListener("error", onError);
  options.target.addEventListener("unhandledrejection", onRejection);
  return () => {
    options.target.removeEventListener("error", onError);
    options.target.removeEventListener("unhandledrejection", onRejection);
  };
}
