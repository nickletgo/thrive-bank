import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { prepareBrowserServer } from "./prepare-browser-server.mjs";
import "./build-service-worker.mjs";

const port = Number(process.env.PLAYWRIGHT_TEST_PORT ?? 3400);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid browser test port.");
await new Promise((resolve, reject) => {
  const probe = createServer();
  probe.once("error", reject);
  probe.listen(port, "127.0.0.1", () => probe.close(resolve));
});
const directory = await mkdtemp(join(tmpdir(), "thrive-review-e2e-"));
let container;
let app;
let stopping;

async function stop() {
  if (stopping) return stopping;
  stopping = (async () => {
    if (app && app.exitCode === null) {
      app.kill("SIGTERM");
      await once(app, "exit");
    }
    if (container) await container.stop();
    await rm(join(directory, "outbox.jsonl"), { force: true });
    await rmdir(directory);
  })();
  return stopping;
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    void stop().then(() => process.exit(0), () => process.exit(1));
  });
}

try {
  container = await new PostgreSqlContainer("postgres:17-alpine").start();
  const env = {
    ...process.env,
    NODE_ENV: "development",
    DATABASE_URL: container.getConnectionUri(),
    BETTER_AUTH_URL: `http://127.0.0.1:${port}`,
    BETTER_AUTH_SECRET: "isolated-browser-test-secret-not-for-deployment",
    EMAIL_DELIVERY: "file",
    TEST_EMAIL_OUTBOX_PATH: join(directory, "outbox.jsonl"),
    THRIVE_E2E: "1",
    VERCEL: "0",
    SENTRY_DSN: "",
    RESEND_API_KEY: "",
  };
  delete env.PILOT_INVITED_EMAILS;
  const migrate = spawn(process.execPath, ["node_modules/drizzle-kit/bin.cjs", "migrate"], {
    env,
    stdio: "inherit",
  });
  const [migrationCode] = await once(migrate, "exit");
  if (migrationCode !== 0) throw new Error("Isolated browser database migration failed.");
  app = spawn(process.execPath, [
    "node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(port),
  ], { env, stdio: ["ignore", "pipe", "pipe"] });
  const lifetime = new AbortController();
  app.once("exit", () => lifetime.abort());
  app.stderr.pipe(process.stderr);
  await new Promise((resolve, reject) => {
    let output = "";
    app.stdout.on("data", (chunk) => {
      process.stdout.write(chunk);
      output = (output + chunk.toString()).slice(-2_000);
      if (/\bReady in\b/.test(output)) resolve();
    });
    app.once("error", reject);
    app.once("exit", () => reject(new Error("The isolated application exited before preparation.")));
  });
  await prepareBrowserServer(env.BETTER_AUTH_URL, { signal: lifetime.signal });
  console.log("THRIVE_E2E_READY");
  const [code] = await once(app, "exit");
  if (!stopping && code !== 0) throw new Error("The isolated browser application stopped unexpectedly.");
} finally {
  await stop();
}
