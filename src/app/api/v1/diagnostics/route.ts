import { auth } from "@/server/auth/auth";
import { createBrowserDiagnosticHandler } from "@/server/observability/http";

export const runtime = "nodejs";

export const POST = createBrowserDiagnosticHandler(auth, {
  environment: process.env.NODE_ENV,
  dsn: process.env.SENTRY_DSN,
});
