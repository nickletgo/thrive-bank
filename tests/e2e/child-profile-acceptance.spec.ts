import { expect, test } from "@playwright/test";

import { openReviewHousehold } from "../support/review-browser";
import { openManagementPage } from "../support/management-browser";

test.use({ serviceWorkers: "block" });

test("Child Profiles reports an unreadable Tentative Action queue", async ({ page }) => {
  const householdId = await openReviewHousehold(page, ["Mia"]);
  const { data: { guardian } } = await (await page.request.get("/api/v1/guardian")).json();
  await page.evaluate(({ householdId, guardianId }) => {
    localStorage.setItem(`thrive-bank:${guardianId}:${householdId}:tentative-actions`, "{");
  }, { householdId, guardianId: guardian.id });
  await page.goto(`/home/child-profiles?household=${householdId}`);
  const management = page.getByRole("main");
  await expect(management.getByRole("heading", { name: "Child Profiles", exact: true })).toBeVisible();
  await expect(management.getByRole("alert")).toHaveText("Stored Tentative Actions could not be read safely.", { timeout: 3_000 });
  await management.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page.getByRole("alertdialog", { name: "Unsent Tentative Actions" })).toBeVisible();
});

test("Child Profiles only shows a sync failure when a profile action is pending", async ({ page }) => {
  const householdId = await openReviewHousehold(page, ["Mia"]);
  const commands = `**/api/v1/households/${householdId}/commands`;
  let denySync = false;
  await page.route(commands, async (route) => {
    if (!denySync) return route.abort();
    return route.fulfill({
      status: 400,
      json: { error: { code: "SYNC_FAILED", message: "Synchronization failed. Try again." } },
    });
  });
  const child = page.getByRole("article", { name: "Mia Child Profile" });
  await child.getByRole("link", { name: "Award stars" }).click();
  const award = page.getByRole("dialog", { name: "Award stars to Mia" });
  await award.getByLabel("Star amount").fill("3");
  await award.getByLabel("Short note").fill("Put books away");
  await award.getByRole("button", { name: "Award 3 Stars", exact: true }).click();
  await expect(child.getByText("Put books away — Tentative")).toBeVisible();
  denySync = true;
  await page.reload();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Synchronization failed. Try again.");

  const profileUrl = `/home/child-profiles?household=${householdId}`;
  const attempted = page.waitForResponse((response) =>
    response.url().endsWith("/commands") && response.status() === 400);
  await page.goto(profileUrl);
  await attempted;
  const management = page.getByRole("main");
  await expect(management.getByRole("heading", { name: "Child Profiles", exact: true })).toBeVisible();
  await expect(management.getByText(/Put books away|Synchronization failed/)).toHaveCount(0);

  denySync = false;
  await page.getByLabel("Child display name").fill("Leo");
  await page.getByRole("button", { name: "Create Leo Child Profile", exact: true }).click();
  await expect(management.getByText("Tentative Child Profile", { exact: true })).toBeVisible();
  denySync = true;
  await page.reload();
  await expect(management.getByRole("alert")).toHaveText("Tentative Actions could not be synchronized.", { timeout: 3_000 });
  await expect(management.getByText("Put books away")).toHaveCount(0);
});

test("Child Profiles manages the new child while Home awards Stars and History includes archived children", async ({ page }, testInfo) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openReviewHousehold(page, []);
  await openManagementPage(page, "Child Profiles");
  await page.getByLabel("Child display name").fill("Kid");
  await page.getByRole("button", { name: "Create Kid Child Profile" }).click();
  const management = page.getByRole("main");
  await expect(management.getByRole("link", { name: /Award stars|Redeem|History/ })).toHaveCount(1);
  await expect(page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "History" })).toBeVisible();
  await expect(management.getByRole("button", { name: /Bank Day|Star Award preset/ })).toHaveCount(0);
  await expect(management.getByText(/Bank Day:|Available Stars|Reserved Stars|Tentative Stars/)).toHaveCount(0);
  const card = management.getByRole("article", { name: "Kid Child Profile", exact: true });
  await expect(card.getByRole("button", { name: "Archive Kid" })).toBeEnabled();
  await expect(card.getByText("Tentative Child Profile")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("profile-actions.png"), style: "nextjs-portal { display: none; }" });

  await page.getByLabel("Child display name").fill("kid");
  await page.getByRole("button", { name: "Create kid Child Profile", exact: true }).click();
  await expect(management.getByRole("alert")).toHaveText("Use a different display name in this Household.");
  await expect(management.getByRole("article")).toHaveCount(1);
  await expect(page.getByLabel("Child display name")).toHaveValue("kid");

  const primary = page.getByRole("navigation", { name: "Primary navigation" });
  await primary.getByRole("link", { name: "Home", exact: true }).click();
  await expect(card.getByText("Available Stars", { exact: true })).toBeVisible();
  await expect(card.getByText("0 Stars", { exact: true })).toBeVisible();
  await expect(card.getByRole("link", { name: "Redeem", exact: true })).toBeVisible();
  await card.getByRole("link", { name: "Award stars", exact: true }).click();
  const award = page.getByRole("dialog", { name: "Award stars to Kid" });
  await award.getByLabel("Star amount").fill("3");
  await award.getByLabel("Short note").fill("Put books away");
  await award.getByRole("button", { name: "Award 3 Stars", exact: true }).click();
  await expect(card.getByText("3 Stars", { exact: true })).toBeVisible();

  await openManagementPage(page, "Child Profiles");
  await card.getByRole("button", { name: "Archive Kid" }).click();
  await expect(card.getByText("Kid is archived.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Restore Kid" })).toBeEnabled();
  await primary.getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByText("Kid is archived. Restore this Child Profile before adding activity.")).toBeVisible();
  await expect(page.getByText("Put books away", { exact: true })).toBeVisible();

  await openManagementPage(page, "Child Profiles");
  await card.getByRole("button", { name: "Restore Kid" }).click();
  await expect(card.getByRole("button", { name: "Archive Kid" })).toBeEnabled();
});

for (const action of ["award", "delete", "archive"] as const) {
test(`an accepted Child Profile is ready to ${action} before delayed Child Profiles refreshes`, async ({ page }) => {
  const bankDay = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
  }).format(new Date()).toUpperCase();
  await openReviewHousehold(page, [], bankDay);
  await openManagementPage(page, "Child Profiles");

  let release!: () => void;
  const readbacks = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) =>
    url.pathname === "/home/child-profiles" || url.pathname.includes("/bank-days/"),
  async (route) => {
    await readbacks;
    await route.continue();
  });
  try {
    await page.getByLabel("Child display name").fill("Mia");
    await page.getByRole("button", { name: "Create Mia Child Profile" }).click();
    const card = page.getByRole("article", { name: "Mia Child Profile", exact: true });
    await expect(card.getByRole("button", { name: "Archive Mia" })).toBeEnabled();
    await expect(card.getByText("Tentative Child Profile")).toHaveCount(0);
    const surface = action === "award"
      ? page.getByRole("dialog", { name: "Award stars to Mia" })
      : action === "delete"
        ? page.getByRole("alertdialog", { name: "Delete Rivera Household permanently?" })
        : card.getByRole("button", { name: "Restore Mia" });
    if (action === "award") {
      await page.getByRole("link", { name: "Home", exact: true }).click();
      await card.getByRole("link", { name: "Award stars" }).click();
    } else if (action === "delete") {
      await openManagementPage(page, "Manage");
      await page.getByRole("button", { name: "Delete Household", exact: true }).click();
    } else {
      await card.getByRole("button", { name: "Archive Mia" }).click();
    }
    await expect(surface).toBeVisible();
    release();
    await page.unrouteAll({ behavior: "wait" });
    await expect(surface).toBeVisible();
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});
}
