import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { openReviewHousehold } from "../support/review-browser";
import { openManagementPage } from "../support/management-browser";

test("Guardian Home stays within a 375px phone viewport after its fonts load", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 900 });
  await openReviewHousehold(page, ["Mia"]);
  await page.evaluate(() => document.fonts.ready);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);
  const signOut = await page
    .getByRole("button", { name: "Sign out", exact: true })
    .boundingBox();
  expect(signOut).not.toBeNull();
  expect(signOut!.x + signOut!.width).toBeLessThanOrEqual(375);
});

test("Home keeps only Child Profiles and their actions, with management available separately", async ({
  page,
}, testInfo) => {
  await openReviewHousehold(page, ["Mia", "Leo", "Noah"]);
  for (const width of [375, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator(".child-card")).toHaveCount(3);
    await expect(
      page.getByRole("heading", { name: "Child Profiles", exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("heading", { name: "Needs your attention" }),
    ).toHaveCount(0);
    await expect(page.getByLabel("Child display name")).toHaveCount(0);
    await expect(page.getByLabel("Catalog Reward name")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Manage Child Profiles", exact: true }),
    ).toHaveCount(0);
    for (const name of ["Mia", "Leo", "Noah"]) {
      const card = page.getByRole("article", { name: `${name} Child Profile` });
      await expect(card.getByRole("link")).toHaveCount(2);
      await expect(
        card.getByRole("link", { name: "Award stars" }),
      ).toBeVisible();
      await expect(card.getByRole("link", { name: "Redeem" })).toBeVisible();
      await expect(card.getByText(/Bank Day/)).toHaveCount(0);
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    expect(
      await page
        .locator(".child-actions a, .bottom-nav a")
        .evaluateAll((links) =>
          links.every((link) => {
            const rect = link.getBoundingClientRect();
            return rect.width >= 44 && rect.height >= 44;
          }),
        ),
    ).toBe(true);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({
      path: testInfo.outputPath(`minimal-home-${width}.png`),
      fullPage: true,
    });
  }

  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Manage", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Manage", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Manage", exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    page.getByRole("heading", { name: "Needs your attention" }),
  ).toBeVisible();
  await openManagementPage(page, "Child Profiles");
  await expect(page.getByLabel("Child display name")).toBeVisible();
  await expect(
    page.getByRole("region", { name: "Manage Child Profiles", exact: true }),
  ).toBeVisible();
  await openManagementPage(page, "Catalog");
  await expect(page.getByLabel("Catalog Reward name")).toBeVisible();
});

test("Home actions keep pending Redemptions in Manage and retain the selected Child Profile in History", async ({
  page,
}) => {
  await openReviewHousehold(page, ["Mia", "Leo", "Noah"]);
  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Manage", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Manage", exact: true }),
  ).toBeVisible();

  await openManagementPage(page, "Catalog");
  await page.getByLabel("Catalog Reward name").fill("Movie night");
  await page.getByLabel("Catalog Reward price").fill("12");
  await page
    .getByRole("button", { name: "Create Movie night Catalog Reward" })
    .click();
  await expect(
    page.getByRole("article", { name: "Movie night Catalog Reward" }),
  ).toBeVisible();
  await expect(
    page.getByRole("article", { name: "Movie night Catalog Reward" })
      .getByText("Active", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Home", exact: true })
    .click();

  const mia = page.getByRole("article", { name: "Mia Child Profile" });
  await mia.getByRole("link", { name: "Award stars" }).click();
  const award = page.getByRole("dialog", { name: "Award stars to Mia" });
  await award.getByLabel("Star amount").fill("20");
  await award.getByLabel("Short note").fill("Helped with dinner");
  await award
    .getByRole("button", { name: "Award 20 Stars", exact: true })
    .click();
  await expect(award).toHaveCount(0);
  await expect(mia.locator(".available-stars")).toContainText("20 Stars");

  await mia.getByRole("link", { name: "Redeem" }).click();
  const redeem = page.getByRole("dialog", { name: "Redeem for Mia" });
  await redeem
    .getByRole("group", { name: "Movie night Catalog Reward" })
    .getByRole("button", { name: "Redeem for 12 Stars" })
    .click();
  await expect(redeem).toHaveCount(0);
  await expect(mia.locator(".available-stars")).toContainText("8 Stars");
  await expect(mia.getByText("Reserved Stars: 12")).toBeVisible();
  await expect(
    page.getByRole("article", {
      name: "Movie night pending Redemption for Mia",
    }),
  ).toHaveCount(0);

  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Manage", exact: true })
    .click();
  const pending = page.getByRole("article", {
    name: "Movie night pending Redemption for Mia",
  });
  await pending.getByRole("button", { name: "Mark fulfilled" }).click();
  await page
    .getByRole("alertdialog", { name: "Mark Movie night fulfilled for Mia" })
    .getByRole("button", { name: "Confirm fulfillment" })
    .click();
  await expect(pending).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Home", exact: true })
    .click();
  await expect(mia.getByText(/Reserved Stars/)).toHaveCount(0);

  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "History", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "History", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("tab", { name: "Mia", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
});

test("An empty Home provides a route to create the first Child Profile in Child Profiles", async ({
  page,
}) => {
  const householdId = await openReviewHousehold(page, []);
  await expect(page.getByLabel("Child display name")).toHaveCount(0);
  await page
    .getByRole("link", { name: "Manage Child Profiles", exact: true })
    .click();
  await expect(page).toHaveURL(`/home/child-profiles?household=${householdId}`);
  await expect(
    page.getByRole("heading", { name: "Child Profiles", level: 1 }),
  ).toBeVisible();
  await page.getByLabel("Child display name").fill("Mia");
  await page.getByRole("button", { name: "Create Mia Child Profile" }).click();
  await expect(
    page.getByText("Tentative Child Profile", { exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Create Child Profile", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Home", exact: true })
    .click();
  await expect(
    page.getByRole("article", { name: "Mia Child Profile" }),
  ).toBeVisible();
  await expect(page).toHaveURL(`/home?household=${householdId}`);
  await expect(
    page.getByRole("heading", { name: "Guardian Home", exact: true }),
  ).toBeVisible();
  await page.goto(`/home?tab=manage`);
  await expect(page).toHaveURL(`/home?household=${householdId}&tab=manage`);
  await expect(
    page.getByRole("heading", { name: "Manage", exact: true }),
  ).toBeVisible();
});
