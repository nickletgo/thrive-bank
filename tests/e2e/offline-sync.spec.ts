import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { offlineTest } from "../support/offline-browser";
import {
  createReviewCatalogReward as createCatalogReward,
  createReviewChildProfile as createChildProfile,
  createReviewHousehold as createHousehold,
  openReviewHousehold,
  seedReviewHousehold,
  signInReviewGuardian as signIn,
} from "../support/review-browser";
import { openManagementPage } from "../support/management-browser";

test("a previously saved Bank Day queue reconciles without blocking other actions", async ({
  page,
}, testInfo) => {
  await signIn(page, `legacy-queue-${testInfo.project.name}-${Date.now()}@example.com`);
  const bankDay = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
  }).format(new Date()).toUpperCase();
  await createHousehold(page, "Rivera Household", bankDay);
  await createChildProfile(page, "Mia");
  await blockCommandSynchronization(page);
  await page.evaluate(async () => {
    const householdId = new URL(location.href).searchParams.get("household");
    const guardianResponse = await fetch("/api/v1/guardian");
    const childrenResponse = await fetch(
      `/api/v1/households/${householdId}/child-profiles`,
    );
    if (!guardianResponse.ok || !childrenResponse.ok) {
      throw new Error("Could not load the authorized queue fixture.");
    }
    const { data: { guardian } } = await guardianResponse.json();
    const { data: { childProfiles } } = await childrenResponse.json();
    const child = childProfiles[0];
    localStorage.setItem(`thrive-bank:${guardian.id}:${householdId}:tentative-actions`, JSON.stringify({
      version: 1,
      actions: [
        {
          envelope: {
            commandId: crypto.randomUUID(),
            type: "BANK_DAY_COMPLETE",
            causalPredecessorIds: [],
            payload: {
              childProfileId: child.id,
              choice: "KEEP",
              acknowledgments: {
                starAwards: true,
                pendingRedemptions: true,
                balances: true,
                upcomingCatalogChanges: true,
              },
            },
          },
          context: {
            label: "Keep Stars for Mia and complete Bank Day",
            childProfileId: child.id,
            childDisplayName: "Mia",
          },
          status: "TENTATIVE",
          createdAt: new Date().toISOString(),
        },
        {
          envelope: {
            commandId: crypto.randomUUID(),
            type: "STAR_AWARD",
            causalPredecessorIds: [],
            payload: {
              childProfileId: child.id,
              amount: 2,
              note: "Saved award from older version",
            },
          },
          context: {
            label: "Award 2 Stars to Mia: Saved award from older version",
            childProfileId: child.id,
            childDisplayName: "Mia",
            tentativeStars: 2,
          },
          status: "TENTATIVE",
          createdAt: new Date().toISOString(),
        },
      ],
    }));
  });
  await page.reload();
  await expect(page.getByText("Stored Tentative Actions could not be read safely."))
    .toHaveCount(0);
  await expect(page.getByText("Keep Stars for Mia and complete Bank Day — Tentative"))
    .toBeVisible();
  await unblockCommandSynchronization(page);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  const child = page.getByRole("article", { name: "Mia Child Profile" });
  await expect(child.locator(".available-stars")).toContainText("2 Stars");
  await expect(page.getByText("Keep Stars for Mia and complete Bank Day — Tentative"))
    .toHaveCount(0);
  await openManagementPage(page, "Manage");
  await expect(page.getByRole("button", { name: "Review Mia" })).toHaveCount(0);
});

offlineTest("ordinary sign-in to an existing Household prepares offline reopening", async ({
  page,
  originConnection,
}, testInfo) => {
  const email = `returning-offline-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await waitForSavedHousehold(page, "Mia");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Guardian email")).toBeVisible();

  await enterSignInCode(page, email, "Rivera Household");
  await expect(page.getByRole("article", { name: "Mia Child Profile" })).toBeVisible();
  await waitForSavedHousehold(page, "Mia");
  originConnection.setOffline(true);
  await reopenHome(page);
  await expect(page.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
  await expect(page.getByRole("article", { name: "Mia Child Profile" })).toBeVisible();
});

for (const choice of ["keep", "redeem"] as const) {
offlineTest(`Bank Day can first be opened offline and completed with a ${choice} choice`, async ({
  page,
  originConnection,
}) => {
  const bankDay = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
  }).format(new Date()).toUpperCase();
  await openReviewHousehold(page, ["Mia"], bankDay);
  await expect.poll(() =>
    page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
  ).toBe(true);
  await createCatalogReward(page, "Movie night", "5");
  await awardStars(page, "Mia", "12", "Helped with dinner");
  await page.reload();
  await openManagementPage(page, "Manage");
  await waitForSavedHousehold(page, "Helped with dinner");
  originConnection.setOffline(true);
  await reopenHome(page);
  await openManagementPage(page, "Manage");
  await page.getByRole("button", { name: "Review Mia" }).click();
  const sheet = page.getByRole("dialog", { name: "Bank Day for Mia" });
  await expect(sheet.getByText("+12 Stars")).toBeVisible();
  await expect(sheet.getByText("Helped with dinner", { exact: false })).toBeVisible();
  await expect(sheet.getByRole("status")).toHaveText(
    "Offline review. Uses the last saved Household view.",
  );
  for (const label of [
    "We reviewed Stars earned.",
    "We reviewed pending Redemptions.",
    "We reviewed Available and Reserved Stars.",
    "We reviewed upcoming Catalog changes.",
  ]) {
    await sheet.getByLabel(label).check();
  }
  if (choice === "keep") {
    await sheet.getByRole("button", { name: "Keep Stars" }).click();
  } else {
    await sheet.getByRole("button", { name: "Redeem", exact: true }).click();
    await page.getByRole("dialog", { name: "Redeem for Mia" })
      .getByRole("button", { name: "Redeem for 5 Stars" }).click();
  }
  const tentativeLabel = choice === "keep"
    ? "Complete Bank Day for Mia — Tentative"
    : "Redeem Movie night for Mia and complete Bank Day — Tentative";
  await expect(page.getByText(tentativeLabel)).toBeVisible();
  originConnection.setOffline(false);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText(tentativeLabel)).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Needs your attention" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review Mia" })).toHaveCount(0);
  const child = page.getByRole("article", { name: "Mia Child Profile" });
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(child.locator(".available-stars"))
    .toContainText(`${choice === "keep" ? 12 : 7} Stars`);
  if (choice === "redeem") {
    await expect(child.getByText("Reserved Stars: 5")).toBeVisible();
  }
});
}

test("installed Guardian shell reopens the last authorized Household offline", async ({
  context,
  page,
}, testInfo) => {
  await openReviewHousehold(page, ["Mia"]);
  await expect(page.getByText("Tentative Child Profile")).toHaveCount(0);

  await expect
    .poll(() =>
      page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
    )
    .toBe(true);
  await expect(page.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
  await expect(
    page.getByRole("article", { name: "Mia Child Profile" }),
  ).toBeVisible();
  const manifest = await page.evaluate(async () =>
    fetch("/manifest.webmanifest").then((response) => response.json()),
  );
  expect(manifest).toMatchObject({
    id: "/home",
    start_url: "/home",
    display: "standalone",
    icons: expect.arrayContaining([
      expect.objectContaining({ src: "/icon-192.png", sizes: "192x192" }),
      expect.objectContaining({ src: "/icon-512.png", sizes: "512x512" }),
    ]),
  });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const response = await caches
          .open("thrive-bank-authorized-v1")
          .then((cache) => cache.match(window.location.href));
        return response?.text();
      }),
    )
    .toContain("Mia");

  await context.setOffline(true);
  await page.evaluate(() => {
    window.location.assign("/home");
  });

  await expect(page.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
  await expect(
    page.getByRole("article", { name: "Mia Child Profile" }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(
    await new AxeBuilder({ page }).analyze().then((result) => result.violations),
  ).toEqual([]);
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("offline-household.png"),
  });
});

offlineTest("History applies foreground changes without downloading its complete ledger again", async ({
  page,
  originConnection,
}) => {
  const householdId = await openReviewHousehold(page, ["Mia"]);
  await expect.poll(() =>
    page.evaluate(() => Boolean(navigator.serviceWorker.controller)),
  ).toBe(true);
  const children = await page.request.get(`/api/v1/households/${householdId}/child-profiles`);
  expect(children.ok()).toBe(true);
  const { data: { childProfiles: [child] } } = await children.json();
  expect(child).toMatchObject({ displayName: "Mia", id: expect.any(String) });
  await awardStars(page, "Mia", "5", "Helped with dinner");
  await page.getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByText("Helped with dinner")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const fullLedgerRequests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname.endsWith("/ledger")) {
      fullLedgerRequests.push(request.url());
    }
  });
  const award = await page.request.post(`/api/v1/households/${householdId}/commands`, {
    data: { commands: [{
      commandId: randomUUID(),
      type: "STAR_AWARD",
      causalPredecessorIds: [],
      payload: { childProfileId: child.id, amount: 7, note: "Read together" },
    }] },
  });
  expect(award.ok()).toBe(true);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByText("Read together")).toBeVisible();
  await expect(page.getByText("12 Stars", { exact: true })).toBeVisible();
  expect(fullLedgerRequests).toEqual([]);

  await waitForSavedHousehold(page, "History");
  originConnection.setOffline(true);
  await replaceDocument(page, () => window.location.reload());
  await expect(page.getByText("Read together")).toBeVisible();
  await expect(page.getByText("Helped with dinner")).toBeVisible();
  await expect(page.getByText("12 Stars", { exact: true })).toBeVisible();
  expect(fullLedgerRequests).toEqual([]);
});

offlineTest("switching between saved children offline preserves History through reload", async ({
  page, originConnection,
}, testInfo) => {
  await signIn(page, `selected-history-${testInfo.project.name}-${Date.now()}@example.com`);
  const { householdId } = await seedReviewHousehold(page, "Rivera Household", ["Mia", "Leo"]);
  await page.goto(`/home?household=${householdId}`);
  await awardStars(page, "Mia", "5", "Mia helped with dinner");
  await awardStars(page, "Leo", "9", "Leo read together");
  await page.getByRole("link", { name: "History", exact: true }).click();
  await page.getByRole("tab", { name: "Mia" }).click();
  await expect(page.getByText("Mia helped with dinner")).toBeVisible();
  await page.getByRole("tab", { name: "Leo" }).click();
  await expect(page.getByText("Leo read together")).toBeVisible();
  await page.getByRole("tab", { name: "Mia" }).click();
  await expect(page.getByText("Mia helped with dinner")).toBeVisible();
  await expect.poll(() => page.evaluate(async () =>
    Boolean(await (await caches.open("thrive-bank-authorized-v1")).match(location.href)),
  )).toBe(true);
  originConnection.setOffline(true);
  await Promise.all([
    page.waitForEvent("domcontentloaded"),
    page.evaluate(() => window.location.reload()),
  ]);
  await expect(page.getByText("Mia helped with dinner")).toBeVisible();
  await page.getByRole("tab", { name: "Leo" }).click();
  await expect(page.getByText("Leo read together")).toBeVisible();
  await replaceDocument(page, () => window.location.reload());
  await expect(page.getByRole("tab", { name: "Leo" }))
    .toHaveAttribute("aria-selected", "true");
  await expect(page.getByText("Leo read together")).toBeVisible();
  await expect(page.getByText("Mia helped with dinner")).toHaveCount(0);
  await expect(page.getByText("9 Stars", { exact: true })).toBeVisible();
});

offlineTest("sign-out revokes another tab before its late History response can restore device data", async ({
  page, context, originConnection,
}, testInfo) => {
  await signIn(page, `history-tabs-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "5", "Private late History");
  const historyUrl = await page.getByRole("link", { name: "History", exact: true }).getAttribute("href");
  expect(historyUrl).toBeTruthy();
  const held = originConnection.holdNextResponse("/ledger");
  const second = await context.newPage();
  try {
    await second.goto(historyUrl!);
    await held.started;
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByLabel("Guardian email")).toBeVisible();
    held.release();
    await expect(second.getByLabel("Guardian email")).toBeVisible();
    expect(await second.evaluate(() => Object.keys(localStorage)
      .filter((key) => key.endsWith(":history")))).toEqual([]);
  } finally {
    held.release();
    await second.close();
  }
});

for (const prefetchHome of [false, true]) {
offlineTest(`an authorized Home document delivered after sign-out cannot reopen the Household${prefetchHome ? " with a concurrent Home prefetch" : ""}`, async ({
  page, context, originConnection,
}, testInfo) => {
  await signIn(page, `late-home-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Guardian Home", exact: true })).toBeVisible();
  await waitForSavedHousehold(page, "Mia");
  await page.waitForLoadState("networkidle");
  // Background cache fetches must not consume the delayed document's hold.
  const held = originConnection.holdNextResponse("/home", { navigationOnly: true });
  const second = await context.newPage();
  try {
    if (prefetchHome) {
      const prefetched = page.waitForResponse(
        (response) => new URL(response.url()).pathname === "/home" &&
          response.request().resourceType() === "fetch",
        { timeout: 5_000 },
      );
      await Promise.all([
        prefetched,
        page.evaluate(async () => {
          const response = await fetch(location.href);
          if (!response.ok) throw new Error("The Home prefetch failed.");
          await response.text();
        }),
      ]);
    }
    const opening = second.goto(page.url());
    await held.started;
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByLabel("Guardian email")).toBeVisible();
    held.release();
    await opening;
    await expect(second.getByLabel("Guardian email")).toBeVisible();
    await expect(second.getByRole("article", { name: "Mia Child Profile" })).toHaveCount(0);
    expect(await second.evaluate(() => Object.keys(localStorage)
      .filter((key) => key.endsWith(":history") || key.endsWith(":tentative-actions"))))
      .toEqual([]);
  } finally {
    held.release();
    await second.close();
  }
});
}

test("confirmed sign-out removes saved incremental History from the device", async ({
  page,
}, testInfo) => {
  await signIn(page, `history-cleanup-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "5", "Private History note");
  await page.getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByText("Private History note")).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage)
    .filter((key) => key.endsWith(":history")))).not.toEqual([]);
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Home", exact: true }).click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Guardian email")).toBeVisible();
  expect(await page.evaluate(() => Object.keys(localStorage)
    .filter((key) => key.endsWith(":history")))).toEqual([]);
});

for (const startingTab of ["Home", "Manage"] as const) {
offlineTest(`saved Home, Manage, and management pages coexist and reopen offline with History from ${startingTab}`, async ({
  page, context, originConnection,
}) => {
  const householdId = await openReviewHousehold(page, ["Mia", "Leo"]);
  await waitForSavedHousehold(page, "Guardian Home");
  const navigation = page.getByRole("navigation", { name: "Primary navigation" });

  await navigation.getByRole("link", { name: "Manage", exact: true }).click();
  await expect(page).toHaveURL(`/home?household=${householdId}&tab=manage`);
  await waitForSavedHousehold(page, "Needs your attention");
  await waitForSavedHousehold(page, "Catalog Reward name", `/home/catalog?household=${householdId}`);
  await openManagementPage(page, "Child Profiles");
  await expect(page.getByLabel("Child display name")).toBeVisible();
  await waitForSavedHousehold(page, "Child display name");
  await navigation.getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByRole("heading", { name: "History", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Mia", exact: true }).click();
  await expect(page).toHaveURL(/[?&]child=/);
  const childHistoryHref = page.url();
  await waitForSavedHousehold(page, "History");
  await navigation.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
  await waitForSavedHousehold(page, "Guardian Home");
  await expect.poll(() => page.evaluate(async (id) => {
    const cache = await caches.open("thrive-bank-authorized-v1");
    return Promise.all([
      `/home?household=${id}`,
      `/home?household=${id}&tab=manage`,
    ].map(async (url) => Boolean(await cache.match(url))));
  }, householdId)).toEqual([true, true]);
  await expect.poll(() => page.evaluate(async ({ id, childHistoryHref }) => {
    const cache = await caches.open("thrive-bank-authorized-v1");
    const missing: string[] = [];
    for (const url of [
      `/home?household=${id}`,
      `/home?household=${id}&tab=manage`,
      `/home/child-profiles?household=${id}`,
      `/home/catalog?household=${id}`,
      childHistoryHref,
    ]) {
      const response = await cache.match(url);
      if (!response) {
        missing.push(url);
        continue;
      }
      const document = new DOMParser().parseFromString(await response.text(), "text/html");
      for (const element of document.querySelectorAll("script[src], link[href]")) {
        const asset = element.getAttribute("src") ?? element.getAttribute("href");
        if (asset?.startsWith("/_next/static/") && !(await caches.match(asset))) {
          missing.push(asset);
        }
      }
    }
    return missing;
  }, { id: householdId, childHistoryHref })).toEqual([]);

  originConnection.setOffline(true);
  const reopened = await context.newPage();
  const pageErrors: string[] = [];
  reopened.on("pageerror", (error) => pageErrors.push(error.message));
  const offlineNavigation = reopened.getByRole("navigation", { name: "Primary navigation" });
  try {
    const startUrl = `${originConnection.url}/home?household=${householdId}${startingTab === "Manage" ? "&tab=manage" : ""}`;
    await reopened.goto(startUrl, {
      waitUntil: "domcontentloaded",
    });
    if (startingTab === "Home") {
    await expect(reopened.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
    await expect(reopened.getByLabel("Child display name")).toHaveCount(0);
    await expect(reopened.getByRole("article", { name: "Mia Child Profile" })
      .getByRole("link", { name: "Award stars" })).toBeVisible();

    const offlinePageData = await reopened.evaluate(async ({ id, historyHref }) => {
      const response = await fetch(`/home?household=${id}&tab=manage&_rsc=offline-tab`, {
        headers: { RSC: "1" },
      });
      const history = await fetch(`${historyHref}&_rsc=offline-history`, {
        headers: { RSC: "1" },
      });
      return {
        contentType: response.headers.get("content-type"),
        document: await response.text(),
        historyUrl: history.url,
      };
    }, { id: householdId, historyHref: childHistoryHref });
    expect(offlinePageData.contentType).toContain("text/html");
    expect(offlinePageData.document).toContain("Needs your attention");
    expect(new URL(offlinePageData.historyUrl).searchParams.get("child"))
      .toBe(new URL(childHistoryHref).searchParams.get("child"));

    await offlineNavigation.getByRole("link", { name: "Manage", exact: true }).click();
    }
    await expect(reopened.getByRole("heading", { name: "Manage", exact: true })).toBeVisible();
    await openManagementPage(reopened, "Child Profiles");
    await expect(reopened.getByLabel("Child display name")).toBeEnabled();
    await openManagementPage(reopened, "Catalog");
    await expect(reopened.getByLabel("Catalog Reward name")).toBeEnabled();

    await offlineNavigation.getByRole("link", { name: "History", exact: true }).click();
    await expect(reopened.getByRole("heading", { name: "History", exact: true })).toBeVisible();
    await reopened.goto("about:blank");
    await reopened.goto(`${originConnection.url}/home/history?household=${householdId}`, {
      waitUntil: "domcontentloaded",
    });
    await expect(reopened.getByRole("heading", { name: "History", exact: true })).toBeVisible();
    await offlineNavigation.getByRole("link", { name: "Home", exact: true }).click();
    await expect(reopened.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
    await expect(reopened.getByLabel("Child display name")).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  } finally {
    await reopened.close();
  }
});
}

offlineTest("saved Home and History remain reachable from each other offline", async ({
  page, originConnection,
}, testInfo) => {
  await signIn(page, `offline-screens-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "5", "Helped with dinner");
  await page.getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByText("Helped with dinner")).toBeVisible();
  await waitForSavedHousehold(page, "History");
  await page.getByRole("link", { name: "Back to Home" }).click();
  await waitForSavedHousehold(page, "Mia");
  originConnection.setOffline(true);
  await reopenHome(page);
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "History" }).click();
  await expect(page.getByRole("heading", { name: "History", exact: true })).toBeVisible();
  await expect(page.getByText("Helped with dinner")).toBeVisible();
  await page.getByRole("link", { name: "Back to Home" }).click();
  await expect(page.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
  await expect(page.getByRole("article", { name: "Mia Child Profile" })
    .getByRole("link", { name: "Award stars" })).toBeVisible();
});

test("cached Household History reopens as History while offline", async ({
  context,
  page,
}, testInfo) => {
  const email = `offline-history-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await openManagementPage(page, "Catalog");
  await waitForSavedHousehold(page, "Catalog Reward name");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "5", "Helped with dinner");

  await page.getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await expect(page.getByText("Helped with dinner")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(async () =>
        Boolean(
          await caches
            .open("thrive-bank-authorized-v1")
            .then((cache) => cache.match(window.location.href)),
        ),
      ),
    )
    .toBe(true);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const cache = await caches.open("thrive-bank-authorized-v1");
        return [...new Set((await cache.keys()).map((request) => new URL(request.url).pathname))].sort();
      }),
    )
    .toEqual(["/home", "/home/catalog", "/home/child-profiles", "/home/history"]);

  await context.setOffline(true);
  await page.evaluate(() => {
    window.location.reload();
  });

  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  await expect(page.getByText("Helped with dinner")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Guardian Home" }),
  ).toHaveCount(0);
});

test("an uncached Household URL never falls back to another Household offline", async ({
  context,
  page,
}, testInfo) => {
  const email = `offline-isolation-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  const riveraUrl = page.url();
  const otherHouseholdId = await page.evaluate(async () => {
    const response = await fetch("/api/v1/households", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Chen Household",
        timeZone: "America/Los_Angeles",
        bankDay: "SATURDAY",
        currency: "USD",
        conversionRate: { stars: 3, minorUnits: 100 },
        awardWarningThreshold: 25,
      }),
    });
    const body = (await response.json()) as {
      data: { household: { id: string } };
    };
    return body.data.household.id;
  });
  await expect
    .poll(() =>
      page.evaluate(
        async (url) =>
          Boolean(
            await caches
              .open("thrive-bank-authorized-v1")
              .then((cache) => cache.match(url)),
          ),
        riveraUrl,
      ),
    )
    .toBe(true);

  await page.goto("/home?setup=new");
  await expect(page.getByLabel("Household name")).toBeVisible();
  await page.goto(riveraUrl);
  await openManagementPage(page, "Manage");
  await expect(
    page.getByRole("heading", { name: "Rivera Household" }),
  ).toBeVisible();
  await context.setOffline(true);
  const uncachedPage = await context.newPage();
  await uncachedPage
    .goto(`/home?household=${otherHouseholdId}`)
    .catch(() => undefined);
  await expect(
    uncachedPage.getByRole("heading", { name: "Rivera Household" }),
  ).toHaveCount(0);
  await expect(
    uncachedPage.getByRole("article", { name: "Mia Child Profile" }),
  ).toHaveCount(0);
});

test("a second Guardian never inherits the previous Guardian's offline Household", async ({
  context,
  page,
}, testInfo) => {
  const firstEmail = `offline-first-guardian-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, firstEmail);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const cached = await caches
          .open("thrive-bank-authorized-v1")
          .then((cache) => cache.match("/home"));
        return cached?.text();
      }),
    )
    .toContain("Rivera Household");

  const secondEmail = `offline-second-guardian-${testInfo.project.name}-${Date.now()}@example.com`;
  const requestedCode = await page.evaluate((email) =>
    fetch("/api/v1/auth/code", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email }),
    }).then((response) => response.ok),
    secondEmail,
  );
  expect(requestedCode).toBe(true);
  const codeResponse = await fetch(
    `${process.env.PLAYWRIGHT_TEST_BASE_URL}/api/test/email-code?email=${encodeURIComponent(secondEmail)}`,
  );
  expect(codeResponse.ok).toBe(true);
  const { code } = (await codeResponse.json()) as { code: string };
  const switchedSession = await page.evaluate(
    ({ email, code }) =>
      fetch("/api/v1/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code }),
      }).then((response) => response.ok),
    { email: secondEmail, code },
  );
  expect(switchedSession).toBe(true);
  await page.goto("/home");
  await expect(page.getByLabel("Household name")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(async () =>
        Boolean(
          await caches
            .open("thrive-bank-authorized-v1")
            .then((cache) => cache.match("/home")),
        ),
      ),
    )
    .toBe(false);

  await context.setOffline(true);
  const coldOpen = await context.newPage();
  await coldOpen.goto("/home").catch(() => undefined);
  await expect(
    coldOpen.getByRole("heading", { name: "Rivera Household" }),
  ).toHaveCount(0);
  await expect(
    coldOpen.getByRole("article", { name: "Mia Child Profile" }),
  ).toHaveCount(0);
});

offlineTest("queued caching retains a visited History URL after navigation", async ({
  page, originConnection,
}) => {
  await openReviewHousehold(page, ["Mia"]);
  await waitForSavedHousehold(page, "Guardian Home");
  const held = originConnection.holdNextResponse("/home/catalog");
  try {
    await openManagementPage(page, "Manage");
    await held.started;
    const navigation = page.getByRole("navigation", { name: "Primary navigation" });
    await navigation.getByRole("link", { name: "History", exact: true }).click();
    await expect(page.getByText("No Ledger Entries yet.")).toBeVisible();
    const historyUrl = page.url();
    await navigation.getByRole("link", { name: "Home", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
    held.release();
    await expect.poll(() => page.evaluate(async (url) => {
      const cache = await caches.open("thrive-bank-authorized-v1");
      return Boolean(await cache.match(url));
    }, historyUrl)).toBe(true);
  } finally {
    held.release();
  }
});

offlineTest("an activated worker saves Home and Manage without a controller or renewed readiness", async ({
  page, originConnection,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.serviceWorker, "controller", { get: () => null });
  });
  await openReviewHousehold(page, ["Mia"]);
  await waitForSavedHousehold(page, "Guardian Home");
  await page.evaluate(() => {
    Object.defineProperty(navigator.serviceWorker, "ready", {
      get: () => new Promise(() => {}),
    });
  });
  await openManagementPage(page, "Manage");
  await waitForSavedHousehold(page, "Needs your attention");
  originConnection.setOffline(true);
  await reopenHome(page);
  await openManagementPage(page, "Manage");
  await expect(page.getByRole("heading", { name: "Manage", exact: true })).toBeVisible();
  originConnection.setOffline(false);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Guardian email")).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const cache = await caches.open("thrive-bank-authorized-v1");
    return (await cache.keys()).length;
  })).toBe(0);
});

test("sign-out remains available while offline-cache activation is pending", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator.serviceWorker, "ready", {
      get: () => new Promise(() => {}),
    });
  });
  await openReviewHousehold(page, ["Mia"]);
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByLabel("Guardian email")).toBeVisible();
});

offlineTest("sign-out cancels a held background management snapshot without restoring device data", async ({
  page, originConnection,
}) => {
  await openReviewHousehold(page, ["Mia"]);
  await waitForSavedHousehold(page, "Mia");
  const cacheErrors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error" &&
      message.text().includes("The authorized Household could not be cached.")) {
      cacheErrors.push(message.text());
    }
  });
  const held = originConnection.holdNextResponse("/home/catalog");
  try {
    await openManagementPage(page, "Manage");
    await held.started;
    await page.getByRole("button", { name: "Sign out", exact: true }).click();
    await expect(page.getByLabel("Guardian email")).toBeVisible();
    held.release();
    expect(await page.evaluate(async () => {
      const cache = await caches.open("thrive-bank-authorized-v1");
      return (await cache.keys()).map((request) => request.url);
    })).toEqual([]);
    expect(cacheErrors).toEqual([]);
  } finally {
    held.release();
  }
});

test("sign-out followed by a different sign-in can cache a new offline Household", async ({
  context,
  page,
}, testInfo) => {
  const firstEmail = `cache-reset-first-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, firstEmail);
  const first = await seedReviewHousehold(page, "Rivera Household", ["Mia"]);
  await page.goto(`/home/child-profiles?household=${first.householdId}`);
  await expect(page.getByRole("article", { name: "Mia Child Profile" })).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(
    page.getByRole("button", { name: "Email me a sign-in code" }),
  ).toBeVisible();

  const secondEmail = `cache-reset-second-${testInfo.project.name}-${Date.now()}@example.com`;
  await enterSignInCode(page, secondEmail);
  const second = await seedReviewHousehold(page, "Chen Household", ["Leo"]);
  await page.goto(`/home?household=${second.householdId}&tab=manage`);
  await waitForSavedHousehold(page, "Chen Household");
  await waitForSavedHousehold(
    page,
    "Leo",
    `/home/child-profiles?household=${second.householdId}`,
  );
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Guardian Home", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(async () => {
    const cache = await caches.open("thrive-bank-authorized-v1");
    const cached = await cache.match("/home");
    if (!cached) return undefined;
    const document = new DOMParser().parseFromString(await cached.text(), "text/html");
    return document.querySelector("h1")?.textContent;
  })).toBe("Guardian Home");
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const cached = await caches
          .open("thrive-bank-authorized-v1")
          .then((cache) => cache.match("/home"));
        return cached?.text();
      }),
    )
    .toContain("Leo");

  await context.setOffline(true);
  await page.goto("/home");
  await expect(page.getByRole("heading", { name: "Guardian Home", exact: true })).toBeVisible();
  await openManagementPage(page, "Manage");
  await expect(
    page.getByRole("heading", { name: "Chen Household" }),
  ).toBeVisible();
  await openManagementPage(page, "Child Profiles");
  await expect(
    page.getByRole("article", { name: "Leo Child Profile" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Rivera Household" }),
  ).toHaveCount(0);
});

test("Guardian queues several action types together and sees partial rejection after reconnecting", async ({
  context,
  page,
}, testInfo) => {
  const email = `offline-actions-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  const { householdId, childProfileIds } = await seedReviewHousehold(page, "Morales Household", ["Mia"]);
  const reward = await page.request.post(`/api/v1/households/${householdId}/catalog`, {
    data: { commandId: randomUUID(), name: "Movie night", price: 8 },
  });
  expect(reward.ok()).toBe(true);
  const award = await page.request.post(`/api/v1/households/${householdId}/commands`, {
    data: { commands: [{
      commandId: randomUUID(),
      type: "STAR_AWARD",
      causalPredecessorIds: [],
      payload: { childProfileId: childProfileIds.Mia, amount: 10, note: "Helped with dinner" },
    }] },
  });
  expect(award.ok()).toBe(true);
  await page.goto(`/home?household=${householdId}&tab=manage`);

  const commandRequests: string[] = [];
  const changeRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/commands") && request.method() === "POST") {
      commandRequests.push(request.url());
    }
    if (request.url().includes("/changes") && request.method() === "GET") {
      changeRequests.push(request.url());
    }
  });

  await waitForSavedHousehold(page, "Movie night", `/home/catalog?household=${householdId}`);
  await waitForSavedHousehold(page, "Available Stars", `/home?household=${householdId}`);
  await openManagementPage(page, "Child Profiles");
  await waitForSavedHousehold(page, "Mia");
  await expect(page.getByRole("article", { name: "Mia Child Profile" })
    .getByRole("button", { name: "Archive Mia" })).toBeEnabled();
  await context.setOffline(true);

  await page.getByLabel("Child display name").fill("Noah");
  await page
    .getByRole("button", { name: "Create Noah Child Profile" })
    .click();
  await expect(
    page.getByText("Create Child Profile Noah — Tentative"),
  ).toBeVisible();

  await openManagementPage(page, "Catalog");
  await page.getByLabel("Catalog Reward name").fill("Bike ride");
  await page.getByLabel("Catalog Reward price").fill("6");
  await page
    .getByRole("button", { name: "Create Bike ride Catalog Reward" })
    .click();
  await expect(
    page.getByText("Create Catalog Reward Bike ride for 6 Stars — Tentative"),
  ).toBeVisible();

  await page.getByRole("link", { name: "Home", exact: true }).click();
  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await card.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill("2");
  await page.getByLabel("Short note").fill("Offline help");
  await page.getByRole("button", { name: "Award 2 Stars" }).click();
  await expect(card.getByText("Offline help — Tentative")).toBeVisible();
  await expect(card.getByText("10 Stars", { exact: true })).toBeVisible();

  await card.getByRole("link", { name: "Redeem" }).click();
  await page.getByRole("button", { name: "Purchase Contribution" }).click();
  const contribution = page.getByRole("dialog", {
    name: "Purchase Contribution for Mia",
  });
  await contribution.getByLabel("Item description").fill("Art supplies");
  await contribution.getByLabel("Item price").fill("10.00");
  await contribution.getByLabel("Star amount").fill("6");
  await contribution
    .getByRole("button", { name: "Review Purchase Contribution" })
    .click();
  await page
    .getByRole("button", { name: "Confirm 6-star contribution" })
    .click();
  await expect(
    page.getByText(
      "Contribute 6 Stars toward Art supplies for Mia — Tentative",
    ),
  ).toBeVisible();

  await card.getByRole("link", { name: "Redeem" }).click();
  await page
    .getByRole("group", { name: "Movie night Catalog Reward" })
    .getByRole("button", { name: "Redeem for 8 Stars" })
    .click();
  await expect(
    page.getByText("Redeem Movie night for Mia — Tentative"),
  ).toBeVisible();

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));

  await expect(
    page.getByRole("article", { name: "Noah Child Profile" }),
  ).toBeVisible();
  await openManagementPage(page, "Catalog");
  await expect(
    page.getByRole("article", { name: "Bike ride Catalog Reward" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars6 Stars",
  );
  await expect(
    page.getByText(
      "Redeem Movie night for Mia — Rejected: This Child Profile does not have enough Available Stars.",
    ),
  ).toBeVisible();
  expect(commandRequests.length).toBeGreaterThan(0);
  expect(
    commandRequests.every((url) => url.endsWith("/commands")),
  ).toBe(true);
  expect(changeRequests.length).toBeGreaterThan(0);
  const requestsBeforeForeground = changeRequests.length;
  await expect
    .poll(async () => {
      await page.evaluate(() =>
        document.dispatchEvent(new Event("visibilitychange")),
      );
      return changeRequests.length;
    })
    .toBeGreaterThan(requestsBeforeForeground);
});

test("app open synchronizes every Household queue while the Household picker is shown", async ({
  page,
}, testInfo) => {
  const email = `offline-picker-sync-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  const riveraId = new URL(page.url()).searchParams.get("household");
  expect(riveraId).toBeTruthy();

  await openManagementPage(page, "Manage");
  await page.getByRole("link", { name: "Create another Household" }).click();
  await createHousehold(page, "Chen Household");
  await createChildProfile(page, "Leo");
  const chenId = new URL(page.url()).searchParams.get("household");
  expect(chenId).toBeTruthy();

  await blockCommandSynchronization(page);
  await page.goto(`/home?household=${riveraId}`);
  await queueAward(page, "Mia", "3", "Rivera offline help");
  await page.goto(`/home?household=${chenId}`);
  await queueAward(page, "Leo", "4", "Chen offline help");
  await page.goto("/home");
  await expect(
    page.getByRole("heading", { name: "Which Household are you using?" }),
  ).toBeVisible();

  await unblockCommandSynchronization(page);
  await page.reload();
  await expect
    .poll(
      () =>
        page.evaluate(async (householdIds) => {
          const positions = await Promise.all(
            householdIds.map(async (householdId) => {
              const profilesResponse = await fetch(
                `/api/v1/households/${householdId}/child-profiles`,
              );
              const profiles = (await profilesResponse.json()) as {
                data: {
                  childProfiles: Array<{
                    availableStars: number;
                  }>;
                };
              };
              return profiles.data.childProfiles[0]?.availableStars;
            }),
          );
          return positions;
        }, [riveraId!, chenId!]),
      { timeout: 10_000 },
    )
    .toEqual([3, 4]);
});

test("background Household synchronization does not replace the displayed Household snapshot", async ({
  page,
}, testInfo) => {
  const email = `offline-background-cache-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  const riveraUrl = page.url();

  await openManagementPage(page, "Manage");
  await page.getByRole("link", { name: "Create another Household" }).click();
  await createHousehold(page, "Chen Household");
  await createChildProfile(page, "Leo");
  const chenId = new URL(page.url()).searchParams.get("household");
  expect(chenId).toBeTruthy();

  await blockCommandSynchronization(page);
  await queueAward(page, "Leo", "4", "Chen offline help");
  await page.goto(riveraUrl);
  await expect
    .poll(() =>
      page.evaluate(async (url) => {
        const cached = await caches
          .open("thrive-bank-authorized-v1")
          .then((cache) => cache.match(url));
        return cached?.text();
      }, riveraUrl),
    )
    .toContain("Mia");

  await unblockCommandSynchronization(page);
  await expect
    .poll(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      return page.evaluate(async (householdId) => {
        const response = await fetch(
          `/api/v1/households/${householdId}/child-profiles`,
        );
        const body = (await response.json()) as {
          data: {
            childProfiles: Array<{ availableStars: number }>;
          };
        };
        return body.data.childProfiles[0]?.availableStars;
      }, chenId!);
    })
    .toBe(4);

  await expect
    .poll(() =>
      page.evaluate(async () => {
        const cached = await caches
          .open("thrive-bank-authorized-v1")
          .then((cache) => cache.match("/home"));
        return cached?.text();
      }),
    )
    .toContain("Mia");
  const cachedHome = await page.evaluate(async () =>
    caches
      .open("thrive-bank-authorized-v1")
      .then((cache) => cache.match("/home"))
      .then((cached) => cached?.text()),
  );
  expect(cachedHome).toContain("Rivera Household");
  expect(cachedHome).not.toContain("Leo");
});

test("more than 100 Tentative Actions reconcile in causal batches", async ({
  context,
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  const email = `offline-batches-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Patel Household");
  await createChildProfile(page, "Mia");
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(page.getByRole("heading", { name: "Guardian Home", exact: true })).toBeVisible();
  await waitForSavedHousehold(page, "Mia");

  await context.setOffline(true);
  await queueAward(page, "Mia", "1", "Batch award 1");
  await seedQueuedAwards(page, 2, 100);
  await queueAward(page, "Mia", "1", "Batch award 101");
  await expect(
    page.getByRole("article", { name: "Mia Child Profile" }).getByText(
      "Tentative Stars: 101",
    ),
  ).toBeVisible();

  const batchSizes: number[] = [];
  page.on("request", (request) => {
    if (!request.url().endsWith("/commands") || request.method() !== "POST") {
      return;
    }
    const body = request.postDataJSON() as { commands?: unknown[] };
    batchSizes.push(body.commands?.length ?? 0);
  });
  await context.setOffline(false);
  await expect
    .poll(
      async () => {
        await page.evaluate(() => window.dispatchEvent(new Event("online")));
        return batchSizes;
      },
      { timeout: 120_000 },
    )
    .toEqual([100, 1]);

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars101 Stars",
    { timeout: 120_000 },
  );
  await expect(card.getByText("Tentative Stars: 101")).toHaveCount(0);
});

test("sign-out warns about unsent Tentative Actions and confirmed sign-out removes private device data", async ({
  context,
  page,
}, testInfo) => {
  const email = `offline-sign-out-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Chen Household");
  await createChildProfile(page, "Mia");

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await waitForSavedHousehold(page, "Mia");
  await context.setOffline(true);
  await card.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill("3");
  await page.getByLabel("Short note").fill("Offline help");
  await page.getByRole("button", { name: "Award 3 Stars" }).click();
  await expect(card.getByText("Offline help — Tentative")).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  const warning = page.getByRole("alertdialog", {
    name: "Unsent Tentative Actions",
  });
  await expect(warning).toContainText(
    "Signing out will remove unsent Tentative Actions",
  );
  expect(
    await new AxeBuilder({ page }).analyze().then((result) => result.violations),
  ).toEqual([]);
  expect(
    await warning
      .getByRole("button")
      .evaluateAll((buttons) =>
        buttons.every((button) => {
          const box = button.getBoundingClientRect();
          return box.width >= 44 && box.height >= 44;
        }),
      ),
  ).toBe(true);
  await warning.getByRole("button", { name: "Keep me signed in" }).click();
  await expect(warning).toHaveCount(0);
  await expect(card.getByText("Offline help — Tentative")).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await context.setOffline(false);
  await warning
    .getByRole("button", { name: "Remove device data and sign out" })
    .click();
  await expect(
    page.getByRole("button", { name: "Email me a sign-in code" }),
  ).toBeVisible();

  const deviceState = await page.evaluate(async () => ({
    keys: Object.keys(localStorage),
    caches: await caches.keys(),
  }));
  expect(
    deviceState.keys.some((key) => key.endsWith(":tentative-actions")),
  ).toBe(false);
  expect(deviceState.caches).not.toContain("thrive-bank-authorized-v1");
  expect(deviceState.caches).not.toContain(
    "thrive-bank-authorized-session-v1",
  );
});

test("Tentative Stars remain separate and cannot fund a Redemption", async ({
  context,
  page,
}, testInfo) => {
  const email = `tentative-stars-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Patel Household");
  await createChildProfile(page, "Mia");
  await createCatalogReward(page, "Movie night", "8");
  await awardStars(page, "Mia", "5", "Helped with dinner");

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await context.setOffline(true);
  await card.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill("2");
  await page.getByLabel("Short note").fill("Offline help");
  await page.getByRole("button", { name: "Award 2 Stars" }).click();

  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars5 Stars",
  );
  await expect(card.getByText("Tentative Stars: 2")).toBeVisible();
  await card.getByRole("link", { name: "Redeem" }).click();
  const reward = page.getByRole("group", {
    name: "Movie night Catalog Reward",
  });
  await expect(reward).toContainText("Needs 3 more Stars");
  await expect(
    reward.getByRole("button", { name: "Not enough Stars" }),
  ).toBeDisabled();
});

test("a failed action does not reject a later independent action for the same Child Profile", async ({
  context,
  page,
}, testInfo) => {
  const email = `independent-actions-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Patel Household");
  await createChildProfile(page, "Mia");
  await createCatalogReward(page, "Movie night", "8");
  await awardStars(page, "Mia", "8", "Helped with dinner");

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await context.setOffline(true);
  await card.getByRole("link", { name: "Redeem" }).click();
  await page
    .getByRole("group", { name: "Movie night Catalog Reward" })
    .getByRole("button", { name: "Redeem for 8 Stars" })
    .click();
  await expect(
    page.getByText("Redeem Movie night for Mia — Tentative"),
  ).toBeVisible();
  const householdId = new URL(page.url()).searchParams.get("household");
  expect(householdId).toBeTruthy();
  const cookie = (await context.cookies())
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  const catalogResponse = await fetch(
    `${process.env.PLAYWRIGHT_TEST_BASE_URL}/api/v1/households/${householdId}/catalog`,
    { headers: { cookie } },
  );
  const catalog = (await catalogResponse.json()) as {
    data: { catalogRewards: Array<{ id: string; name: string }> };
  };
  const reward = catalog.data.catalogRewards.find(
    (candidate) => candidate.name === "Movie night",
  );
  const staleStateResponse = await fetch(
    `${process.env.PLAYWRIGHT_TEST_BASE_URL}/api/v1/households/${householdId}/catalog/${reward?.id}`,
    {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        cookie,
      },
      body: JSON.stringify({
        commandId: crypto.randomUUID(),
        action: "SUSPEND",
      }),
    },
  );
  expect(staleStateResponse.ok).toBe(true);

  await card.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill("2");
  await page.getByLabel("Short note").fill("Independent offline help");
  await page.getByRole("button", { name: "Award 2 Stars" }).click();
  await expect(card.getByText("Tentative Stars: 2")).toBeVisible();

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));

  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars10 Stars",
  );
  await expect(
    page.getByText(
      "Redeem Movie night for Mia — Rejected: That Catalog Reward is suspended.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText(/Independent offline help — Rejected:/),
  ).toHaveCount(0);
});

test("a queued Catalog Reward is created before its dependent Redemption", async ({
  context,
  page,
}, testInfo) => {
  const email = `catalog-redemption-chain-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Patel Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "5", "Helped with dinner");

  const householdId = new URL(page.url()).searchParams.get("household");
  expect(householdId).toBeTruthy();
  await expect.poll(() => page.evaluate(async (id) => {
    const cache = await caches.open("thrive-bank-authorized-v1");
    const response = await cache.match(`/home?household=${id}`);
    if (!response) return undefined;
    const document = new DOMParser().parseFromString(await response.text(), "text/html");
    return document.querySelector(
      'article[aria-label="Mia Child Profile"] .available-stars strong',
    )?.textContent?.trim();
  }, householdId)).toBe("5 Stars");
  await openManagementPage(page, "Manage");
  await waitForSavedHousehold(page, "Patel Household");
  await openManagementPage(page, "Catalog");
  await waitForSavedHousehold(page, "Catalog Reward name");
  await context.setOffline(true);
  await page.getByLabel("Catalog Reward name").fill("Bike ride");
  await page.getByLabel("Catalog Reward price").fill("5");
  await page
    .getByRole("button", { name: "Create Bike ride Catalog Reward" })
    .click();
  await expect(
    page.getByText("Create Catalog Reward Bike ride for 5 Stars — Tentative"),
  ).toBeVisible();

  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(page).toHaveURL(`/home?household=${householdId}`);
  await expect(page.locator(".tab-loading")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
  const child = page.getByRole("article", { name: "Mia Child Profile" });
  await expect(child.getByText("5 Stars", { exact: true })).toBeVisible();
  await child.getByRole("link", { name: "Redeem" }).click();
  const redemption = page.getByRole("dialog", { name: "Redeem for Mia" });
  await expect(redemption).toBeVisible();
  await redemption
    .getByRole("group", { name: "Bike ride Catalog Reward" })
    .getByRole("button", { name: "Redeem for 5 Stars" })
    .click();
  await expect(
    page.getByText("Redeem Bike ride for Mia — Tentative"),
  ).toBeVisible();

  await context.setOffline(false);
  await page.reload();

  const refreshedChild = page.getByRole("article", {
    name: "Mia Child Profile",
  });
  await expect(refreshedChild.locator(".available-stars")).toContainText(
    "Available Stars0 Stars",
  );
  await expect(refreshedChild.getByText("Reserved Stars: 5")).toBeVisible();
  await expect(
    page.getByText(/Bike ride for Mia — Rejected:/),
  ).toHaveCount(0);
});

async function reopenHome(page: import("@playwright/test").Page) {
  await replaceDocument(page, () => window.location.assign("/home"));
}

// WebKit can report the replaced document's load for a same-URL reload, and the
// development server's connections keep "networkidle" unreliable, so wait for the
// new document itself instead.
async function replaceDocument(
  page: import("@playwright/test").Page,
  navigate: () => void,
) {
  await page.evaluate(() => {
    (window as Window & { __replacedDocument?: true }).__replacedDocument = true;
  });
  await page.evaluate(navigate);
  await page.waitForFunction(() =>
    !(window as Window & { __replacedDocument?: true }).__replacedDocument &&
    document.readyState === "complete");
}

async function waitForSavedHousehold(
  page: import("@playwright/test").Page,
  expectedContent: string,
  url?: string,
) {
  try {
    await expect.poll(
      () => page.evaluate(async (savedUrl) => {
        const cache = await caches.open("thrive-bank-authorized-v1");
        const response = await cache.match(savedUrl ?? location.href);
        return response?.text();
      }, url),
      { timeout: 15_000 },
    ).toContain(expectedContent);
  } catch (error) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const state = await Promise.race([
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.getRegistration();
          const cache = await caches.open("thrive-bank-authorized-v1");
          return {
            url: location.href,
            documentState: document.readyState,
            controlled: Boolean(navigator.serviceWorker.controller),
            activeWorker: registration?.active?.state,
            waitingWorker: registration?.waiting?.state,
            savedUrls: (await cache.keys()).map((request) => request.url),
          };
        }),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve({ diagnostics: "timed out" }), 2_000);
        }),
      ]);
      console.info("Offline snapshot timeout:", JSON.stringify({ expectedContent, url, state }));
    } catch {
      console.info("Offline snapshot timeout: page diagnostics unavailable.");
    } finally {
      if (timer) clearTimeout(timer);
    }
    throw error;
  }
}

async function enterSignInCode(
  page: import("@playwright/test").Page,
  email: string,
  householdName?: string,
) {
  await page.getByLabel("Guardian email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByText(`Enter the code sent to ${email}`)).toBeVisible();
  const response = await fetch(
    `${process.env.PLAYWRIGHT_TEST_BASE_URL}/api/test/email-code?email=${encodeURIComponent(email)}`,
  );
  expect(response.ok).toBe(true);
  const result = (await response.json()) as { code: string };
  await page.getByLabel("Six-digit code").fill(result.code);
  await page.getByRole("button", { name: "Enter Thrive Bank" }).click();
  await expect(page).toHaveURL(/\/home/, { timeout: 15_000 });
  await expect(
    page.getByRole("heading", {
      name: householdName ? "Guardian Home" : /Set up your Household|Which Household are you using\?/,
    }),
  ).toBeVisible({ timeout: 15_000 });
}

async function awardStars(
  page: import("@playwright/test").Page,
  child: string,
  amount: string,
  note: string,
) {
  const card = page.getByRole("article", {
    name: `${child} Child Profile`,
  });
  await card.getByRole("link", { name: "Award stars" }).click();
  await fillAwardForm(page, amount, note);
  await page.getByRole("button", { name: `Award ${amount} Stars` }).click();
  await expect(card.getByText(`${note} — Tentative`)).toHaveCount(0);
  await expect(card.locator(".available-stars")).toContainText(
    `Available Stars${amount} Stars`,
  );
}

async function queueAward(
  page: import("@playwright/test").Page,
  child: string,
  amount: string,
  note: string,
) {
  const card = page.getByRole("article", {
    name: `${child} Child Profile`,
  });
  await card.getByRole("link", { name: "Award stars" }).click();
  await fillAwardForm(page, amount, note);
  await page.getByRole("button", { name: `Award ${amount} Stars` }).click();
  await expect(card.getByText(`${note} — Tentative`)).toBeVisible();
}

async function fillAwardForm(
  page: import("@playwright/test").Page,
  amount: string,
  note: string,
) {
  const amountInput = page.getByLabel("Star amount");
  const noteInput = page.getByLabel("Short note");
  const submit = page.getByRole("button", {
    name: `Award ${amount} Stars`,
  });
  await amountInput.fill(amount);
  await noteInput.fill(note);
  await expect
    .poll(async () => {
      if ((await amountInput.inputValue()) !== amount) {
        await amountInput.fill(amount);
      }
      if ((await noteInput.inputValue()) !== note) {
        await noteInput.fill(note);
      }
      return submit.isEnabled();
    }, { timeout: 15_000 })
    .toBe(true);
}

async function seedQueuedAwards(
  page: import("@playwright/test").Page,
  first: number,
  last: number,
) {
  await page.evaluate(
    ({ firstIndex, lastIndex }) => {
      const queueKey = Object.keys(localStorage).find((key) =>
        key.endsWith(":tentative-actions"),
      );
      if (!queueKey) {
        throw new Error("The Tentative Action queue was not created.");
      }
      const queue = JSON.parse(localStorage.getItem(queueKey) ?? "null") as {
        actions: Array<{
          envelope: {
            commandId: string;
            payload: { note: string };
          };
          context: { label: string };
          createdAt: string;
        }>;
      };
      const template = queue.actions[0];
      if (!template) {
        throw new Error("The Tentative Action template was not found.");
      }
      for (let index = firstIndex; index <= lastIndex; index += 1) {
        const note = `Batch award ${index}`;
        queue.actions.push({
          ...template,
          envelope: {
            ...template.envelope,
            commandId: crypto.randomUUID(),
            payload: { ...template.envelope.payload, note },
          },
          context: {
            ...template.context,
            label: `Award 1 Stars to Mia: ${note}`,
          },
          createdAt: new Date().toISOString(),
        });
      }
      localStorage.setItem(queueKey, JSON.stringify(queue));
    },
    { firstIndex: first, lastIndex: last },
  );
}

async function blockCommandSynchronization(
  page: import("@playwright/test").Page,
) {
  await page.addInitScript(installCommandSynchronizationBlocker);
  await page.evaluate(installCommandSynchronizationBlocker);
  await page.evaluate(() => {
    sessionStorage.setItem("thrive-bank:test:block-commands", "true");
  });
}

async function unblockCommandSynchronization(
  page: import("@playwright/test").Page,
) {
  await page.evaluate(() => {
    sessionStorage.removeItem("thrive-bank:test:block-commands");
  });
}

function installCommandSynchronizationBlocker() {
  const testWindow = window as typeof window & {
    __thriveBankNativeFetch?: typeof window.fetch;
  };
  if (testWindow.__thriveBankNativeFetch) {
    return;
  }
  const nativeFetch = window.fetch.bind(window);
  testWindow.__thriveBankNativeFetch = nativeFetch;
  window.fetch = (input, init) => {
    const requestUrl =
      typeof input === "string" || input instanceof URL
        ? new URL(input, window.location.href)
        : new URL(input.url);
    const method =
      init?.method ??
      (typeof input === "string" || input instanceof URL
        ? "GET"
        : input.method);
    if (
      sessionStorage.getItem("thrive-bank:test:block-commands") === "true" &&
      method.toUpperCase() === "POST" &&
      /^\/api\/v1\/households\/[^/]+\/commands$/u.test(requestUrl.pathname)
    ) {
      return Promise.reject(new TypeError("Failed to fetch"));
    }
    return nativeFetch(input, init);
  };
}
import { randomUUID } from "node:crypto";
