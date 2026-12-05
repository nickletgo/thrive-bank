export type DiagnosticRuntime = "server" | "browser" | "edge";

const errorTypes = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError"]);

// Rebuild rather than redact: new SDK fields and nested private values cannot escape.
export function privateErrorEvent(input: unknown, runtime: DiagnosticRuntime) {
  try {
    if (runtime !== "server" && runtime !== "browser" && runtime !== "edge") return null;
    const event = record(input);
    if (!event || (event.type !== undefined && event.type !== "error")) return null;
    const values = record(event.exception)?.values;
    if (!Array.isArray(values) || !values.length) return null;
    const first = record(values[0]);
    if (!first) return null;
    const reportedType = first.type;
    const type = typeof reportedType === "string" && errorTypes.has(reportedType) ? reportedType : "Error";
    return {
      event_id: crypto.randomUUID().replaceAll("-", ""),
      timestamp: Date.now() / 1_000,
      platform: "javascript",
      level: "error" as const,
      exception: { values: [{ type, value: "Production error; private details removed." }] },
      tags: { runtime },
    };
  } catch {
    return null;
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}
