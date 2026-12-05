import http from "node:http";
import { readFile } from "node:fs/promises";

import AxeBuilder from "@axe-core/playwright";
import { expect, test as browserTest } from "@playwright/test";

import { openReviewHousehold } from "../support/review-browser";

// Publish the actual worker with a new release identifier on a loopback origin.
// Browser registration, installation, waiting, and activation remain real.
const test = browserTest.extend<{
  releaseOrigin: {
    url: string;
    publishUpdate: () => void;
    setCommandsOffline: (offline: boolean) => void;
    setAssetsOffline: (offline: boolean) => void;
    setLegacyAssetCache: (legacy: boolean) => void;
    setWorkerUnavailable: (unavailable: boolean) => void;
    blockShellAsset: () => Promise<void>;
    restoreShellAsset: () => void;
    setGuardianDelay: (milliseconds: number) => void;
    waitForGuardianRequest: () => Promise<void>;
  };
}>({
  releaseOrigin: async ({}, runWithOrigin) => {
    const upstream = new URL(process.env.PLAYWRIGHT_TEST_BASE_URL ?? "http://127.0.0.1:3000");
    if (upstream.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(upstream.hostname)) {
      throw new Error("PWA release checks require a local HTTP test server.");
    }
    let release = 1;
    let commandsOffline = false;
    let assetsOffline = false;
    let legacyAssetCache = false;
    let workerUnavailable = false;
    let shellAssetFailed: (() => void) | undefined;
    let guardianDelay = 0;
    let guardianRequestStarted = Promise.resolve();
    let markGuardianRequestStarted: (() => void) | null = null;
    const server = http.createServer((request, response) => {
      if (request.url === "/icon-512.png" && shellAssetFailed) {
        response.writeHead(503, { "cache-control": "no-store" });
        response.end();
        shellAssetFailed();
        return;
      }
      if (assetsOffline && new URL(request.url ?? "/", upstream).pathname.startsWith("/_next/")) {
        response.destroy();
        return;
      }
      if (commandsOffline && request.method === "POST" &&
        new URL(request.url ?? "/", upstream).pathname.endsWith("/commands")) {
        response.destroy();
        return;
      }
      if (request.url === "/service-worker.js") {
        if (workerUnavailable) {
          response.writeHead(503);
          response.end();
          return;
        }
        void readFile("public/service-worker.js", "utf8").then((worker) => {
          if (legacyAssetCache) {
            worker = worker.replace(
              "event.respondWith(applicationAssetResponse(request));",
              `event.respondWith(caches.match(request).then((cached) =>
                cached ?? fetch(request).then(async (result) => {
                  if (result.ok) {
                    const cache = await caches.open(SHELL_CACHE);
                    await cache.put(request, result.clone());
                  }
                  return result;
                })));`,
            );
          }
          response.writeHead(200, { "content-type": "application/javascript", "cache-control": "no-store" });
          response.end(`${worker}\n// Local browser-test release ${release}\n`);
        }).catch(() => { response.writeHead(500); response.end(); });
        return;
      }
      const forward = () => {
        const forwarded = http.request(new URL(request.url ?? "/", upstream), {
          method: request.method,
          headers: {
            ...request.headers,
            host: upstream.host,
            ...(request.headers.origin ? { origin: upstream.origin } : {}),
          },
        }, (result) => {
          response.writeHead(result.statusCode ?? 502, result.headers);
          result.pipe(response);
        });
        forwarded.on("error", () => response.destroy());
        request.pipe(forwarded);
      };
      if (guardianDelay && new URL(request.url ?? "/", upstream).pathname === "/api/v1/guardian") {
        const delay = guardianDelay;
        guardianDelay = 0;
        markGuardianRequestStarted?.();
        setTimeout(forward, delay);
        return;
      }
      forward();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing release test origin.");
    try {
      await runWithOrigin({
        url: `http://127.0.0.1:${address.port}`,
        publishUpdate: () => { release += 1; },
        setCommandsOffline: (value) => { commandsOffline = value; },
        setAssetsOffline: (value) => { assetsOffline = value; },
        setLegacyAssetCache: (value) => { legacyAssetCache = value; release += 1; },
        setWorkerUnavailable: (value) => { workerUnavailable = value; },
        blockShellAsset: () => new Promise<void>((resolve) => { shellAssetFailed = resolve; }),
        restoreShellAsset: () => { shellAssetFailed = undefined; },
        setGuardianDelay: (milliseconds) => {
          guardianDelay = milliseconds;
          guardianRequestStarted = new Promise((resolve) => {
            markGuardianRequestStarted = resolve;
          });
        },
        waitForGuardianRequest: () => guardianRequestStarted,
      });
    } finally {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      await closed;
    }
  },
  baseURL: async ({ releaseOrigin }, runWithBaseURL) => runWithBaseURL(releaseOrigin.url),
});

test("an update waits for consent and never reloads another tab's unfinished form", async ({
  page, context, releaseOrigin,
}, testInfo) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await page.getByLabel("Guardian email").fill("unfinished@example.com");
  let editorNavigations = 0;
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) editorNavigations += 1; });
  releaseOrigin.publishUpdate();
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await expect(page.getByRole("status").filter({ hasText: "Update ready" })).toBeVisible();
  await expect(page.getByLabel("Guardian email")).toHaveValue("unfinished@example.com");
  await expect(page.getByLabel("Guardian email")).toBeFocused();
  await expect.poll(() => page.evaluate(async () =>
    (await navigator.serviceWorker.ready).waiting?.state)).toBe("installed");
  expect(editorNavigations).toBe(0);

  await page.getByRole("button", { name: "Review update" }).click();
  const confirmation = page.getByRole("dialog", { name: "Update Thrive Bank" });
  await expect(confirmation.getByText(/Unsubmitted form entries/)).toBeVisible();
  await expect(confirmation.getByRole("button", { name: "Not now" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(confirmation.getByRole("button", { name: "Update and reload" })).toBeFocused();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("update-confirmation.png"), fullPage: true });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: "Review update" })).toBeFocused();
  await expect(page.getByLabel("Guardian email")).toHaveValue("unfinished@example.com");

  const otherTab = await context.newPage();
  await otherTab.goto(releaseOrigin.url);
  await otherTab.getByRole("button", { name: "Review update" }).click();
  await otherTab.getByRole("button", { name: "Update and reload" }).click();
  await expect(otherTab.getByRole("button", { name: "Review update" })).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "App updated in another tab" })).toBeVisible();
  await expect(page.getByLabel("Guardian email")).toHaveValue("unfinished@example.com");
  expect(editorNavigations).toBe(0);
  await expect.poll(() => page.evaluate(async () =>
    (await navigator.serviceWorker.ready).waiting === null)).toBe(true);
  await otherTab.close();
});

test("offline status is explicit and a waiting update cannot reload the disconnected app", async ({
  page, context, releaseOrigin,
}) => {
  await page.goto("/");
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  releaseOrigin.publishUpdate();
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await expect(page.getByRole("button", { name: "Review update" })).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByRole("status").filter({ hasText: "Offline. Only a previously saved Household" }))
    .toBeVisible();
  await page.getByRole("button", { name: "Review update" }).click();
  await page.getByRole("button", { name: "Update and reload" }).click();
  await expect(page.getByRole("dialog", { name: "Update Thrive Bank" }).getByRole("alert")).toHaveText(
    "Reconnect before updating. Your current app and Tentative Actions stay here.",
  );
  await expect.poll(() => page.evaluate(async () =>
    (await navigator.serviceWorker.ready).waiting?.state)).toBe("installed");
  await page.getByRole("button", { name: "Not now" }).click();
  await context.setOffline(false);
  await expect(page.getByRole("status").filter({ hasText: "Offline. Only a previously saved Household" }))
    .toHaveCount(0);
});

test("queued Tentative Actions survive an opted-in update and are accepted exactly once", async ({
  page, releaseOrigin,
}) => {
  await openReviewHousehold(page, ["Mia"]);
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  const mia = page.getByRole("article", { name: "Mia Child Profile" });
  releaseOrigin.setCommandsOffline(true);
  await mia.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill("7");
  await page.getByLabel("Short note").fill("Saved before the update");
  await page.getByRole("button", { name: "Award 7 Stars" }).click();
  await expect(mia.getByText("Saved before the update — Tentative")).toBeVisible();
  await expect(mia.locator(".available-stars")).toContainText("0 Stars");

  await mia.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Short note").fill("Still editing");
  await page.getByRole("button", { name: "Close Star Award" }).click();

  releaseOrigin.setGuardianDelay(5_000);
  await page.reload();
  await expect(mia.getByText("Saved before the update — Tentative")).toBeVisible();
  await releaseOrigin.waitForGuardianRequest();
  releaseOrigin.publishUpdate();
  await page.evaluate(async () => (await navigator.serviceWorker.ready).update());
  await expect(page.getByRole("status").filter({ hasText: "Update ready" })).toBeVisible();
  await expect(mia.getByText("Saved before the update — Tentative")).toBeVisible();

  await page.getByRole("button", { name: "Review update" }).click();
  await expect(page.getByRole("dialog", { name: "Update Thrive Bank" })
    .getByText(/Queued Tentative Actions stay on this device/)).toBeVisible();
  await Promise.all([
    page.waitForEvent("domcontentloaded"),
    page.getByRole("button", { name: "Update and reload" }).click(),
  ]);
  await expect(mia.getByText("Saved before the update — Tentative")).toBeVisible();
  await expect(mia.locator(".available-stars")).toContainText("0 Stars");
  await expect(page.getByRole("button", { name: "Review update" })).toHaveCount(0);
  releaseOrigin.setCommandsOffline(false);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(mia.locator(".available-stars")).toContainText("7 Stars");
  await expect(mia.getByText("Saved before the update — Tentative")).toHaveCount(0);
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "History" }).click();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await expect(page.getByText("Saved before the update", { exact: true })).toHaveCount(1);
});

test("a failed offline installation is explained and can be retried without losing form entries", async ({
  page, releaseOrigin,
}) => {
  releaseOrigin.setWorkerUnavailable(true);
  await page.goto("/");
  await page.getByLabel("Guardian email").fill("keep-this-entry@example.com");
  await expect(page.getByRole("status").filter({ hasText: "Offline setup is unavailable" })).toBeVisible();
  releaseOrigin.setWorkerUnavailable(false);
  await page.getByRole("button", { name: "Retry offline setup" }).click();
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  await expect(page.getByRole("status").filter({ hasText: "Offline setup is unavailable" })).toHaveCount(0);
  await expect(page.getByLabel("Guardian email")).toHaveValue("keep-this-entry@example.com");
});

test("offline setup recovers when the first worker cannot save a shell asset", async ({
  page, releaseOrigin,
}) => {
  const failed = releaseOrigin.blockShellAsset();
  await page.goto("/");
  await failed;
  await expect.poll(() => page.evaluate(async () =>
    Boolean(await navigator.serviceWorker.getRegistration()),
  )).toBe(false);
  releaseOrigin.restoreShellAsset();
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
  expect(await page.evaluate(async () =>
    Boolean(await (await caches.open("thrive-bank-shell-v1")).match("/icon-512.png")),
  )).toBe(true);
});

test("a cached mutable sign-in bundle is refreshed before hydrating a new page", async ({
  page,
}, testInfo) => {
  const guidance =
    "Local test: no email is sent. Your one-time code will be filled in automatically.";
  await page.goto("/");
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  const scripts = await page
    .locator("script[src]")
    .evaluateAll((elements) =>
      elements.map((element) => (element as HTMLScriptElement).src),
    );
  let signInBundle: { url: string; source: string } | undefined;
  for (const url of scripts) {
    const response = await page.request.get(url);
    const source = await response.text();
    if (source.includes(guidance)) {
      signInBundle = { url, source };
      break;
    }
  }
  expect(signInBundle).toBeDefined();
  await page.evaluate(
    async ({ url, source }) => {
      const cache = await caches.open("thrive-bank-shell-v1");
      await cache.put(
        url,
        new Response(source, {
          headers: {
            "content-type": "application/javascript",
            "cache-control": "no-cache, must-revalidate",
          },
        }),
      );
    },
    {
      url: signInBundle!.url,
      source: signInBundle!.source.replaceAll(
        guidance,
        "Outdated cached sign-in guidance.",
      ),
    },
  );

  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.reload();
  await expect(page.getByLabel("Guardian email")).toBeEnabled();
  expect(errors).toEqual([]);
  await expect(page.getByText(guidance, { exact: true })).toBeVisible();
  await page
    .getByLabel("Guardian email")
    .fill(`fresh-bundle-${testInfo.project.name}-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByLabel("Six-digit code")).toHaveValue(/^\d{6}$/);
  await page.getByRole("button", { name: "Enter Thrive Bank" }).click();
  await expect(
    page.getByRole("heading", { name: "Guardian Home" }),
  ).toBeVisible();
  expect(errors).toEqual([]);
});

test("immutable assets stay cached and mutable assets remain available offline", async ({
  page,
  releaseOrigin,
}) => {
  await page.goto("/");
  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  await page.evaluate(async () => {
    const cache = await caches.open("thrive-bank-shell-v1");
    for (const [name, policy] of [
      ["immutable", "public, max-age=31536000, immutable"],
      ["mutable", "no-cache, must-revalidate"],
    ]) {
      await cache.put(
        `/_next/static/${name}-cache-check.js`,
        new Response(`${name} cached asset`, {
          headers: {
            "content-type": "application/javascript",
            "cache-control": policy,
          },
        }),
      );
    }
  });

  expect(
    await page.evaluate(async () =>
      (await fetch("/_next/static/immutable-cache-check.js")).text(),
    ),
  ).toBe("immutable cached asset");

  releaseOrigin.setAssetsOffline(true);
  for (const name of ["immutable", "mutable"]) {
    const asset = await page.evaluate(async (name) => {
      const response = await fetch(`/_next/static/${name}-cache-check.js`);
      return { status: response.status, text: await response.text() };
    }, name);
    expect(asset).toEqual({ status: 200, text: `${name} cached asset` });
  }
});

test("a stale legacy worker reproduces the sign-in error and an opted-in update restores login", async ({
  page, releaseOrigin,
}, testInfo) => {
  const guidance =
    "Local test: no email is sent. Your one-time code will be filled in automatically.";
  const oldGuidance = "We'll email a one-time code that expires in five minutes.";
  releaseOrigin.setLegacyAssetCache(true);
  await page.goto("/");
  await expect.poll(() =>
    page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
  ).toBe(true);

  const scripts = await page.locator("script[src]").evaluateAll((elements) =>
    elements.map((element) => (element as HTMLScriptElement).src),
  );
  let staleBundleSeeded = false;
  for (const url of scripts) {
    const response = await page.request.get(url);
    const source = await response.text();
    if (!source.includes(guidance)) continue;
    await page.evaluate(async ({ url, source }) => {
      const cache = await caches.open("thrive-bank-shell-v1");
      await cache.put(url, new Response(source, {
        headers: {
          "content-type": "application/javascript",
          "cache-control": "no-cache, must-revalidate",
        },
      }));
    }, { url, source: source.replaceAll(guidance, oldGuidance) });
    staleBundleSeeded = true;
    break;
  }
  expect(staleBundleSeeded).toBe(true);

  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.reload();
  await expect(page.getByText(oldGuidance, { exact: true })).toBeVisible();
  await expect.poll(() =>
    errors.some((message) => message.includes("Hydration failed")),
  ).toBe(true);
  await testInfo.attach("legacy-worker-hydration-error", {
    body: errors.join("\n"),
    contentType: "text/plain",
  });

  releaseOrigin.setLegacyAssetCache(false);
  await page.evaluate(async () =>
    (await navigator.serviceWorker.ready).update(),
  );
  await expect(page.getByRole("button", { name: "Review update" })).toBeVisible();
  await page.getByRole("button", { name: "Review update" }).click();
  errors.length = 0;
  await Promise.all([
    page.waitForEvent("domcontentloaded"),
    page.getByRole("button", { name: "Update and reload" }).click(),
  ]);
  await expect(page.getByText(guidance, { exact: true })).toBeVisible();
  await expect(page.getByLabel("Guardian email")).toBeEnabled();
  await expect(page.getByRole("button", { name: "Review update" })).toHaveCount(0);
  expect(errors).toEqual([]);

  await page.getByLabel("Guardian email")
    .fill(`legacy-update-${testInfo.project.name}-${Date.now()}@example.com`);
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByLabel("Six-digit code")).toHaveValue(/^\d{6}$/);
  await page.getByRole("button", { name: "Enter Thrive Bank" }).click();
  await expect(page.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
  expect(errors).toEqual([]);
});
