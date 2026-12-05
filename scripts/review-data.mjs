import { createReviewHousehold } from "./review-fixture.mjs";

const origin = process.env.BETTER_AUTH_URL;
const email = process.env.REVIEW_GUARDIAN_EMAIL;
if (!origin || !email || !process.argv.includes("--confirm")) {
  console.error("Set BETTER_AUTH_URL and REVIEW_GUARDIAN_EMAIL, then pass --confirm to create a separate Practice Household.");
  process.exit(1);
}
const url = new URL(origin);
if (url.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(url.hostname)) {
  throw new Error("Review data requires HTTPS or a loopback development origin.");
}
if (!process.stdin.isTTY) throw new Error("Enter the email code in an interactive terminal; do not pipe or log codes.");

async function request(path, body, cookie) {
  const response = await fetch(new URL(path, url), {
    method: "POST",
    headers: {
      "content-type": "application/json", origin: url.origin,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
    redirect: "error",
  });
  if (!response.ok) throw new Error(`Review request failed (HTTP ${response.status}). Check access and the application; no credentials were logged.`);
  return response;
}

await request("/api/v1/auth/code", { email });
process.stderr.write("Enter the six-digit code from your invited Guardian email (hidden): ");
const code = await new Promise((resolve, reject) => {
  let value = "";
  process.stdin.setRawMode(true);
  process.stdin.resume();
  function read(data) {
    const text = data.toString();
    if (text === "\u0003" || text === "\u0004") {
      finish();
      reject(new Error("Review setup cancelled."));
    } else if (text === "\r" || text === "\n") {
      if (!/^\d{6}$/.test(value)) return;
      finish();
      resolve(value);
    } else if (text === "\u007f") {
      value = value.slice(0, -1);
    } else if (/^\d+$/.test(text) && value.length + text.length <= 6) {
      value += text;
    }
  }
  function finish() {
    process.stdin.off("data", read);
    process.stdin.setRawMode(false);
    process.stdin.pause();
    process.stderr.write("\n");
  }
  process.stdin.on("data", read);
});
const session = await request("/api/v1/auth/session", { email, code });
const cookie = session.headers.getSetCookie().map((header) => header.split(";")[0]).join("; ");
if (!cookie) throw new Error("The server did not establish a Guardian session.");
try {
  const household = await createReviewHousehold(async (path, body) => {
    const response = await request(path, body, cookie);
    return (await response.json()).data;
  });
  console.log(`Practice Household created: ${household.id}. Sign in normally to review it. Delete only this Household when finished.`);
} finally {
  const response = await fetch(new URL("/api/v1/auth/session", url), {
    method: "DELETE", headers: { cookie, origin: url.origin }, redirect: "error",
  });
  if (!response.ok) throw new Error("Review data session could not be signed out. Revoke it before sharing this device.");
}
