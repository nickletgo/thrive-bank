import type { createAuth } from "@/server/auth/auth";
import { browserDiagnosticBody, type BrowserDiagnosticResponse } from "./contract";
import { createProductionErrorReporter } from "./reporting";

export function createBrowserDiagnosticHandler(
  auth: ReturnType<typeof createAuth>,
  options: Omit<Parameters<typeof createProductionErrorReporter>[0], "runtime">,
) {
  const reporter = createProductionErrorReporter({ ...options, runtime: "browser" });
  return async function report(request: Request) {
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session) {
      return Response.json(
        { error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } },
        { status: 401 },
      );
    }
    let body: unknown;
    try {
      const raw = await request.text();
      body = raw.length <= 256 ? JSON.parse(raw) : undefined;
    } catch {
      body = undefined;
    }
    const parsed = browserDiagnosticBody.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: { code: "DIAGNOSTIC_INVALID", message: "Only a categorical error type is accepted." } },
        { status: 400 },
      );
    }
    const error = new Error();
    error.name = parsed.data.type;
    if (!(await reporter.report(error))) {
      return Response.json(
        { error: { code: "DIAGNOSTIC_UNAVAILABLE", message: "Production error reporting is unavailable." } },
        { status: 503, headers: { "cache-control": "no-store" } },
      );
    }
    return Response.json(
      { data: { received: true } } satisfies BrowserDiagnosticResponse,
      { status: 202, headers: { "cache-control": "no-store" } },
    );
  };
}
