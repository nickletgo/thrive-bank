import { randomUUID } from "node:crypto";

export async function prepareBrowserServer(origin, { signal, fetch: fetchRequest = fetch } = {}) {
  const base = new URL(origin);
  if (base.protocol !== "http:" || base.hostname !== "127.0.0.1" ||
    base.username || base.password || base.pathname !== "/" || base.search || base.hash) {
    throw new Error("Browser preparation requires the isolated loopback test server.");
  }
  let cookie = "";
  const assets = new Set();
  async function send(path, method = "GET", data) {
    const response = await fetchRequest(new URL(path, base), {
      method,
      redirect: "error",
      signal: AbortSignal.any([AbortSignal.timeout(20_000), ...(signal ? [signal] : [])]),
      headers: {
        origin: base.origin,
        ...(cookie ? { cookie } : {}),
        ...(data ? { "content-type": "application/json", "idempotency-key": randomUUID() } : {}),
      },
      ...(data ? { body: JSON.stringify(data) } : {}),
    });
    if (!response.ok) throw new Error(`Browser preparation failed: ${method} ${path} (${response.status}).`);
    return response;
  }
  async function json(path, method = "GET", data) {
    return (await send(path, method, data)).json();
  }
  async function page(path) {
    const html = await (await send(path)).text();
    for (const match of html.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)) {
      const asset = new URL(match[1].replaceAll("&amp;", "&"), base);
      if (asset.origin === base.origin && asset.pathname.startsWith("/_next/static/")) assets.add(asset.href);
    }
  }

  await page("/");
  const email = `browser-warmup-${randomUUID()}@example.com`;
  await json("/api/v1/auth/code", "POST", { email });
  const { code } = await json(`/api/test/email-code?email=${encodeURIComponent(email)}`);
  const session = await send("/api/v1/auth/session", "POST", { email, code });
  cookie = session.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  await session.arrayBuffer();
  if (!cookie) throw new Error("Browser preparation did not establish its synthetic session.");
  const bankDay = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", weekday: "long",
  }).format(new Date()).toUpperCase();
  const { data: { household } } = await json("/api/v1/households", "POST", {
    name: "Browser preparation", timeZone: "America/Los_Angeles", bankDay,
    currency: "USD", conversionRate: { stars: 3, minorUnits: 100 }, awardWarningThreshold: 25,
  });
  const { data: { childProfile } } = await json(`/api/v1/households/${household.id}/child-profiles`, "POST", {
    displayName: "Preparation Child",
  });
  await json(`/api/v1/households/${household.id}/catalog`, "POST", {
    commandId: randomUUID(), name: "Preparation Reward", price: 5,
  });
  for (const path of [
    `/home?household=${household.id}`,
    `/home?household=${household.id}&tab=manage`,
    `/home/catalog?household=${household.id}`,
    `/home/child-profiles?household=${household.id}`,
    `/home/history?household=${household.id}&child=${childProfile.id}`,
  ]) await page(path);
  for (const path of [
    "/api/v1/guardian",
    `/api/v1/households/${household.id}/changes`,
    `/api/v1/households/${household.id}/child-profiles/${childProfile.id}/ledger`,
    `/api/v1/households/${household.id}/bank-days/${childProfile.id}`,
  ]) await (await send(path)).arrayBuffer();
  for (const asset of assets) await (await send(asset)).arrayBuffer();
  const deletion = await json(`/api/v1/households/${household.id}/commands`, "POST", {
    commands: [{
      commandId: randomUUID(), type: "HOUSEHOLD_DELETE", causalPredecessorIds: [],
      payload: { confirmationName: "Browser preparation" },
    }],
  });
  if (deletion.data.outcomes[0]?.status !== "ACCEPTED") {
    throw new Error("Browser preparation could not remove its synthetic Household.");
  }
  await (await send("/api/v1/auth/session", "DELETE")).arrayBuffer();
}
