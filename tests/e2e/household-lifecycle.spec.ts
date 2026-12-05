import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { randomUUID } from "node:crypto";

import { offlineTest } from "../support/offline-browser";
import { openManagementPage } from "../support/management-browser";
import {
  createReviewChildProfile as createChildProfile,
  createReviewHousehold as createHousehold,
  openReviewHousehold,
  seedReviewHousehold,
  signInReviewGuardian as signIn,
} from "../support/review-browser";

test("Guardian archives a Child Profile without losing its Stars or History", async ({ page }, testInfo) => {
  await signIn(page, `lifecycle-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await createChildProfile(page, "Leo");
  await awardStars(page, "Mia", "7", "Helped with dinner");
  const card = page.getByRole("article", { name: "Mia Child Profile", exact: true });
  await openManagementPage(page, "Child Profiles");
  const management = page.getByRole("region", { name: "Manage Child Profiles" });
  await management.getByRole("button", { name: "Archive Mia", exact: true }).click();
  await expect(card.getByRole("button", { name: "Restore Mia" })).toBeEnabled();
  await expect(management.getByText("Mia is archived.")).toBeVisible();
  await page.getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByRole("heading", { name: "History", exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "Mia", exact: true }).click();
  await expect(page.getByText("Helped with dinner", { exact: true })).toBeVisible();
  await expect(page.getByText("7 Stars", { exact: true })).toBeVisible();
  await expect(page.getByText("Mia is archived. Restore this Child Profile before adding activity."))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Correct", exact: true })).toHaveCount(0);
});

test("Guardian restores an archived Child Profile with its earned Stars", async ({ page }, testInfo) => {
  await signIn(page, `restore-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "7", "Helped with dinner");
  await openManagementPage(page, "Child Profiles");
  const management = page.getByRole("region", { name: "Manage Child Profiles" });
  await management.getByRole("button", { name: "Archive Mia", exact: true }).click();
  await expect(management.getByText("Mia is archived.")).toBeVisible();
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(management.getByRole("button", { name: "Restore Mia" })).toBeEnabled();
  await openManagementPage(page, "Child Profiles");
  await management.getByRole("button", { name: "Restore Mia", exact: true }).click();
  const card = page.getByRole("article", { name: "Mia Child Profile", exact: true });
  await expect(card.getByRole("button", { name: "Archive Mia" })).toBeEnabled();
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(card.getByText("7 Stars", { exact: true })).toBeVisible();
});

offlineTest("an earlier Tentative Star Award blocks archival until it is accepted", async ({ page, originConnection }, testInfo) => {
  await signIn(page, `archive-pending-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await openManagementPage(page, "Child Profiles");
  await expect.poll(() => page.evaluate(async () => {
    const cache = await caches.open("thrive-bank-authorized-v1");
    return Boolean(await cache.match(location.href));
  })).toBe(true);
  await page.getByRole("link", { name: "Home", exact: true }).click();
  originConnection.setOffline(true);
  await awardStars(page, "Mia", "7", "Offline award");
  await expect(page.getByText("Offline award", { exact: false })).toBeVisible();
  await openManagementPage(page, "Child Profiles");
  const management = page.getByRole("region", { name: "Manage Child Profiles" });
  await expect(page.getByText("Offline award — Tentative")).toHaveCount(0);
  await management.getByRole("button", { name: "Archive Mia", exact: true }).click();
  await expect(management.getByRole("alert")).toHaveText(
    "Resolve earlier Tentative Actions for Mia before archiving.",
  );
  await expect(page.getByText("Archive Mia — Tentative")).toHaveCount(0);
  originConnection.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(page.getByRole("article", { name: "Mia Child Profile", exact: true }).getByText("7 Stars", { exact: true })).toBeVisible();
  await openManagementPage(page, "Child Profiles");
  await management.getByRole("button", { name: "Archive Mia", exact: true }).click();
  await expect(management.getByText("Mia is archived.")).toBeVisible();
});

offlineTest("archive and restore remain Tentative offline until reconciliation", async ({ page, originConnection }, testInfo) => {
  await signIn(page, `archive-offline-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "7", "Helped with dinner");
  await openManagementPage(page, "Child Profiles");
  const management = page.getByRole("region", { name: "Manage Child Profiles" });
  originConnection.setOffline(true);
  await management.getByRole("button", { name: "Archive Mia", exact: true }).click();
  await expect(page.getByText("Archive Mia — Tentative")).toBeVisible();
  const card = page.getByRole("article", { name: "Mia Child Profile", exact: true });
  await expect(card).toBeVisible();
  originConnection.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(card.getByRole("button", { name: "Restore Mia" })).toBeEnabled();
  await expect(management.getByText("Mia is archived.")).toBeVisible();
  originConnection.setOffline(true);
  await management.getByRole("button", { name: "Restore Mia", exact: true }).click();
  await expect(page.getByText("Restore Mia — Tentative")).toBeVisible();
  await expect(card.getByRole("button", { name: "Restore Mia" })).toBeDisabled();
  originConnection.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(card.getByRole("button", { name: "Archive Mia" })).toBeEnabled();
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(card.getByText("7 Stars", { exact: true })).toBeVisible();
});

test("permanent Household deletion requires its name and cannot reopen the old URL", async ({ page }, testInfo) => {
  await signIn(page, `delete-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  const oldUrl = page.url();
  await openManagementPage(page, "Manage");
  await page.getByRole("button", { name: "Delete Household", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete Rivera Household permanently?" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(/Child Profiles, Star Ledger, Catalog, Redemptions, and Bank Days/)).toBeVisible();
  const confirmation = dialog.getByRole("button", { name: "Delete Rivera Household permanently", exact: true });
  await expect(confirmation).toBeDisabled();
  await dialog.getByLabel("Type Rivera Household to confirm").fill("Rivera");
  await expect(confirmation).toBeDisabled();
  await dialog.getByLabel("Type Rivera Household to confirm").fill("Rivera Household");
  await confirmation.click();
  await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
  await page.goto(oldUrl);
  await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
  await expect(page.getByText("Mia", { exact: true })).toHaveCount(0);
  await expect(page).not.toHaveURL(oldUrl);
});

offlineTest("accepted Household deletion cancels a held background snapshot without restoring erased data", async ({
  page, originConnection,
}) => {
  const householdId = await openReviewHousehold(page, ["Mia"]);
  const oldUrl = page.url();
  await expect.poll(() => page.evaluate(async () => {
    const cache = await caches.open("thrive-bank-authorized-v1");
    return Boolean(await cache.match(location.href));
  })).toBe(true);

  const held = originConnection.holdNextResponse("/home/catalog");
  try {
    await openManagementPage(page, "Manage");
    await held.started;
    await page.getByRole("button", { name: "Delete Household", exact: true }).click();
    const dialog = page.getByRole("alertdialog", { name: "Delete Rivera Household permanently?" });
    await dialog.getByLabel("Type Rivera Household to confirm").fill("Rivera Household");
    await dialog.getByRole("button", { name: "Delete Rivera Household permanently", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
    held.release();
    expect(await page.evaluate(async () => {
      const cache = await caches.open("thrive-bank-authorized-v1");
      return (await cache.keys()).map((request) => request.url);
    })).toEqual([]);
    await page.goto(oldUrl);
    await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
    await expect(page.getByRole("article", { name: "Mia Child Profile" })).toHaveCount(0);
    await expect(page).not.toHaveURL(new RegExp(`household=${householdId}`));
  } finally {
    held.release();
  }
});

offlineTest("a queued Household deletion clears only that Household after switching", async ({ page, originConnection }, testInfo) => {
  await signIn(page, `delete-switch-${testInfo.project.name}-${Date.now()}@example.com`);
  const { householdId: deletedHouseholdId } = await seedReviewHousehold(page, "Rivera Household", ["Mia"]);
  const cabin = await seedReviewHousehold(page, "Cabin Household", ["Leo"]);
  const award = await page.request.post(`/api/v1/households/${cabin.householdId}/commands`, {
    data: { commands: [{
      commandId: randomUUID(),
      type: "STAR_AWARD",
      causalPredecessorIds: [],
      payload: { childProfileId: cabin.childProfileIds.Leo, amount: 3, note: "Cabin kindness" },
    }] },
  });
  expect(award.ok()).toBe(true);
  await page.goto(`/home?household=${deletedHouseholdId}&tab=manage`);
  await expect(page.getByRole("heading", { name: "Rivera Household", exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(async (householdId) => {
    const cache = await caches.open("thrive-bank-authorized-v1");
    return Promise.all([
      `/home?household=${householdId}&tab=manage`,
      `/home/child-profiles?household=${householdId}`,
    ].map(async (url) => Boolean(await cache.match(url))));
  }, deletedHouseholdId)).toEqual([true, true]);
  originConnection.setOffline(true);
  await page.getByRole("button", { name: "Delete Household", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete Rivera Household permanently?" });
  await dialog.getByLabel("Type Rivera Household to confirm").fill("Rivera Household");
  await dialog.getByRole("button", { name: "Delete Rivera Household permanently", exact: true }).click();
  await expect(page.getByText("Delete Rivera Household permanently — Tentative")).toBeVisible();
  await openManagementPage(page, "Child Profiles");
  await expect(page.getByRole("article", { name: "Mia Child Profile", exact: true })).toBeVisible();
  await openManagementPage(page, "Manage");
  const delayedDeletion = originConnection.holdNextResponse("/commands");
  originConnection.setOffline(false);
  await page.getByRole("link", { name: "Cabin Household", exact: true }).click();
  await delayedDeletion.started;
  await openManagementPage(page, "Manage");
  await expect(page.getByRole("heading", { name: "Cabin Household", exact: true })).toBeVisible();
  delayedDeletion.release();
  await expect.poll(() => page.evaluate((householdId) =>
    Object.keys(localStorage).filter((key) => key.includes(`:${householdId}:`)),
  deletedHouseholdId)).toEqual([]);
  await expect(page.getByRole("link", { name: "Rivera Household", exact: true })).toHaveCount(0);
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(page.getByRole("article", { name: "Leo Child Profile", exact: true })
    .getByText("3 Stars", { exact: true })).toBeVisible();
  await openManagementPage(page, "Child Profiles");
  await page.reload();
  await expect(page.getByRole("article", { name: "Leo Child Profile", exact: true })).toBeVisible();
  await expect(page.getByText("Mia", { exact: true })).toHaveCount(0);
});

offlineTest("deletion revokes another tab and a delayed History response cannot restore erased data", async ({
  page, context, originConnection,
}, testInfo) => {
  await signIn(page, `delete-race-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "7", "Private family note");
  const homeUrl = page.url();
  const householdId = new URL(homeUrl).searchParams.get("household")!;
  const historyUrl = await page.getByRole("link", { name: "History", exact: true }).getAttribute("href");
  const delayed = originConnection.holdNextResponse("/ledger");
  const otherTab = await context.newPage();
  await otherTab.goto(new URL(historyUrl!, homeUrl).href);
  await delayed.started;
  await openManagementPage(page, "Manage");
  await page.getByRole("button", { name: "Delete Household", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete Rivera Household permanently?" });
  await dialog.getByLabel("Type Rivera Household to confirm").fill("Rivera Household");
  await dialog.getByRole("button", { name: "Delete Rivera Household permanently", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
  delayed.release();
  await expect(otherTab.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
  await otherTab.goto(homeUrl);
  await expect(otherTab.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
  expect(await page.evaluate(async (removedId) => {
    const storage = Object.keys(localStorage).filter((key) => key.includes(`:${removedId}:`));
    const cache = await caches.open("thrive-bank-authorized-v1");
    return { storage, savedViews: (await cache.keys()).map((key) => key.url) };
  }, householdId)).toEqual({ storage: [], savedViews: [] });
});

offlineTest("a lost accepted deletion response reconciles without reopening the Household", async ({
  page, originConnection,
}, testInfo) => {
  await signIn(page, `delete-retry-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  const oldUrl = page.url();
  await openManagementPage(page, "Manage");
  await page.getByRole("button", { name: "Delete Household", exact: true }).click();
  const dialog = page.getByRole("alertdialog", { name: "Delete Rivera Household permanently?" });
  await dialog.getByLabel("Type Rivera Household to confirm").fill("Rivera Household");
  const lost = originConnection.loseNextResponse("/commands");
  await dialog.getByRole("button", { name: "Delete Rivera Household permanently", exact: true }).click();
  await lost;
  await expect(page.getByText("Delete Rivera Household permanently — Tentative")).toBeVisible();
  originConnection.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
  await page.goto(oldUrl);
  await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
});

test("a pending Redemption explains why a Child Profile cannot be archived", async ({ page }, testInfo) => {
  await signIn(page, `archive-redemption-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "7", "Helped with dinner");
  await openManagementPage(page, "Catalog");
  await page.getByLabel("Catalog Reward name").fill("Movie night");
  await page.getByLabel("Catalog Reward price").fill("5");
  await page.getByRole("button", { name: "Create Movie night Catalog Reward" }).click();
  await expect(page.getByRole("article", { name: "Movie night Catalog Reward" }).getByText("Active"))
    .toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).click();
  const card = page.getByRole("article", { name: "Mia Child Profile", exact: true });
  await card.getByRole("link", { name: "Redeem", exact: true }).click();
  await page.getByRole("dialog", { name: "Redeem for Mia" })
    .getByRole("button", { name: "Redeem for 5 Stars" }).click();
  await expect(page.getByRole("dialog", { name: "Redeem for Mia" })).toHaveCount(0);
  await openManagementPage(page, "Child Profiles");
  const management = page.getByRole("region", { name: "Manage Child Profiles" });
  await management.getByRole("button", { name: "Archive Mia", exact: true }).click();
  await expect(management.getByRole("alert")).toContainText(/pending Redemption/i);
  await expect(card.getByRole("button", { name: "Archive Mia" })).toBeEnabled();
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(card.getByText("Reserved Stars: 5")).toBeVisible();
});

test("a Household deleted elsewhere is removed when this device synchronizes", async ({ page }, testInfo) => {
  await signIn(page, `delete-elsewhere-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  const householdId = new URL(page.url()).searchParams.get("household")!;
  const response = await page.request.post(`/api/v1/households/${householdId}/commands`, {
    data: { commands: [{
      commandId: crypto.randomUUID(),
      type: "HOUSEHOLD_DELETE",
      causalPredecessorIds: [],
      payload: { confirmationName: "Rivera Household" },
    }] },
  });

  expect(response.ok()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
  expect(await page.evaluate((removedId) =>
    Object.keys(localStorage).filter((key) => key.includes(`:${removedId}:`)),
  householdId)).toEqual([]);
});

test("remote deletion clears a saved Household when worker readiness remains pending", async ({ page }) => {
  const householdId = await openReviewHousehold(page, ["Mia"]);
  const savedUrl = page.url();
  await expect.poll(() => page.evaluate(async () => {
    const cache = await caches.open("thrive-bank-authorized-v1");
    return Boolean(await cache.match(location.href));
  })).toBe(true);
  await page.evaluate(() => {
    Object.defineProperty(navigator.serviceWorker, "ready", {
      get: () => new Promise(() => {}),
    });
  });
  const response = await page.request.post(`/api/v1/households/${householdId}/commands`, {
    data: { commands: [{
      commandId: crypto.randomUUID(),
      type: "HOUSEHOLD_DELETE",
      causalPredecessorIds: [],
      payload: { confirmationName: "Rivera Household" },
    }] },
  });
  expect(response.ok()).toBe(true);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
  expect(await page.evaluate(async (removedId) => ({
    localKeys: Object.keys(localStorage).filter((key) => key.includes(`:${removedId}:`)),
    savedPages: (await (await caches.open("thrive-bank-authorized-v1")).keys()).length,
  }), householdId)).toEqual({ localKeys: [], savedPages: 0 });
  await page.goto(savedUrl);
  await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();
  await expect(page.getByRole("article", { name: "Mia Child Profile" })).toHaveCount(0);
});

for (const width of [375, 768]) {
    for (const colorScheme of ["light", "dark"] as const) {
      test(`lifecycle controls are accessible at ${width}px in ${colorScheme} mode`, async ({ page }, testInfo) => {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        await signIn(page, `lifecycle-a11y-${width}-${colorScheme}-${testInfo.project.name}-${Date.now()}@example.com`);
        await createHousehold(page, "Rivera Household");
        await createChildProfile(page, "Mia");
        await openManagementPage(page, "Child Profiles");
        const management = page.getByRole("region", { name: "Manage Child Profiles" });
        await management.getByRole("button", { name: "Archive Mia", exact: true }).click();
        await expect(management.getByRole("button", { name: "Restore Mia", exact: true })).toBeVisible();
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        expect(await page.locator(".household-lifecycle button, .household-lifecycle a")
          .evaluateAll((controls) => controls.filter((control) => {
            const rect = control.getBoundingClientRect();
            return rect.width < 44 || rect.height < 44;
          }).map((control) => control.textContent))).toEqual([]);
        await page.screenshot({ path: testInfo.outputPath("archived-profiles.png"), fullPage: true });
        await openManagementPage(page, "Manage");
        await page.getByRole("button", { name: "Delete Household", exact: true }).click();
        const dialog = page.getByRole("alertdialog", { name: "Delete Rivera Household permanently?" });
        const input = dialog.getByLabel("Type Rivera Household to confirm");
        await expect(input).toBeFocused();
        await input.fill("Rivera Household");
        await page.keyboard.press("Tab");
        await expect(dialog.getByRole("button", { name: "Keep Household" })).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(dialog.getByRole("button", { name: "Delete Rivera Household permanently", exact: true })).toBeFocused();
        await page.keyboard.press("Tab");
        await expect(input).toBeFocused();
        expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const bounds = await dialog.boundingBox();
        expect(bounds).not.toBeNull();
        expect(bounds!.x).toBeGreaterThanOrEqual(0);
        expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
        expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(900);
        await page.screenshot({ path: testInfo.outputPath("delete-confirmation.png") });
        await page.keyboard.press("Escape");
        await expect(dialog).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Delete Household", exact: true })).toBeFocused();
      });
    }
  }
offlineTest("a Star Award rejected after archival remains visible with its reason", async ({ page, originConnection }, testInfo) => {
  await signIn(page, `archive-rejected-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await openManagementPage(page, "Child Profiles");
  originConnection.setOffline(true);
  await page.getByRole("button", { name: "Archive Mia", exact: true }).click();
  await expect(page.getByText("Archive Mia — Tentative")).toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await awardStars(page, "Mia", "2", "Award after queued archive");
  originConnection.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("article", { name: "Mia Child Profile", exact: true })).toHaveCount(0);
  await expect(page.getByRole("status", { name: "Tentative Actions" }))
    .toContainText(/Award after queued archive.*Rejected:/);
});

offlineTest("archiving one child does not stale another child's offline Bank Day review", async ({
  page, originConnection,
}, testInfo) => {
  await signIn(page, `archive-bank-day-${testInfo.project.name}-${Date.now()}@example.com`);
  const bankDay = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", weekday: "long",
  }).format(new Date()).toUpperCase();
  await createHousehold(page, "Rivera Household", bankDay);
  await createChildProfile(page, "Mia");
  await createChildProfile(page, "Leo");
  await page.reload();
  await openManagementPage(page, "Child Profiles");
  await page.getByRole("button", { name: "Archive Mia", exact: true }).click();
  await expect(page.getByText("Mia is archived.")).toBeVisible();
  const refreshed = page.waitForResponse(async (response) =>
    response.url().includes("/bank-days/") && response.ok() &&
    (await response.text()).includes("New accepted award for Leo"));
  await page.getByRole("link", { name: "Home", exact: true }).click();
  await awardStars(page, "Leo", "7", "New accepted award for Leo");
  await refreshed;
  await openManagementPage(page, "Manage");
  originConnection.setOffline(true);
  await page.getByRole("button", { name: "Review Leo", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Bank Day for Leo" });
  await expect(review.getByText("New accepted award for Leo", { exact: false })).toBeVisible();
  await expect(review.getByText("+7 Stars")).toBeVisible();
});

offlineTest("newer restoration supersedes a delayed archive acceptance on this device", async ({
  page, originConnection,
}, testInfo) => {
  await signIn(page, `archive-superseded-${testInfo.project.name}-${Date.now()}@example.com`);
  await createHousehold(page, "Rivera Household");
  const childProfileId = await createChildProfile(page, "Mia");
  const householdId = new URL(page.url()).searchParams.get("household")!;
  const card = page.getByRole("article", { name: "Mia Child Profile", exact: true });
  await openManagementPage(page, "Child Profiles");
  const delayed = originConnection.holdNextResponse("/commands");
  await page.getByRole("button", { name: "Archive Mia", exact: true }).click();
  await delayed.started;
  const restored = await page.request.post(`/api/v1/households/${householdId}/commands`, {
    data: { commands: [{
      commandId: crypto.randomUUID(),
      type: "CHILD_PROFILE_RESTORE",
      causalPredecessorIds: [],
      payload: { childProfileId },
    }] },
  });
  expect((await restored.json()).data.outcomes[0].status).toBe("ACCEPTED");
  delayed.release();
  await expect(page.getByText("Archive Mia — Tentative")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Archive Mia", exact: true })).toBeVisible();
  await expect(card).toBeVisible();
});

async function awardStars(page: Page, name: string, amount: string, note: string) {
  await page.getByRole("article", { name: `${name} Child Profile`, exact: true })
    .getByRole("link", { name: "Award stars" }).click();
  const sheet = page.getByRole("dialog", { name: `Award stars to ${name}` });
  await sheet.getByLabel("Star amount").fill(amount);
  await sheet.getByLabel("Short note").fill(note);
  await sheet.getByRole("button", { name: `Award ${amount} Stars` }).click();
  await expect(sheet).toHaveCount(0);
}
