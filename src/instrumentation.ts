import { createProductionErrorReporter } from "@/server/observability/reporting";
import { createUnavailableWarning } from "@/server/observability/warning";

const reporter = createProductionErrorReporter({
  environment: process.env.NODE_ENV,
  dsn: process.env.SENTRY_DSN,
  runtime: process.env.NEXT_RUNTIME === "edge" ? "edge" : "server",
});
const warnUnavailable = createUnavailableWarning();

export async function onRequestError(error: unknown) {
  if (!(await reporter.report(error)) && process.env.NODE_ENV === "production") {
    warnUnavailable();
  }
}
