import { spawn } from "node:child_process";
import { once } from "node:events";

const build = spawn(process.execPath, ["node_modules/next/dist/bin/next", "build"], {
  stdio: "inherit",
  env: {
    ...process.env,
    THRIVE_RELEASE_BUILD: "1",
    EMAIL_DELIVERY: "resend",
    BETTER_AUTH_SECRET: "local-build-only-secret-not-for-deployment",
    BETTER_AUTH_URL: "http://127.0.0.1:3400",
    DATABASE_URL: "postgresql://build:build@127.0.0.1:1/build",
    PILOT_INVITED_EMAILS: "",
    SENTRY_DSN: "",
    VERCEL: "0",
  },
});
const [code] = await once(build, "exit");
process.exitCode = typeof code === "number" ? code : 1;
