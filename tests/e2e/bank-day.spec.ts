import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { openManagementPage } from "../support/management-browser";
import {
  createReviewCatalogReward as createCatalogReward,
  openReviewHousehold,
} from "../support/review-browser";

test("Guardian completes one Child Profile Bank Day from the phone view", async ({
  page,
}, testInfo) => {
  const auditTimeout = 15_000;
  testInfo.setTimeout(testInfo.timeout + auditTimeout);
  const bankDay = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
  }).format(new Date()).toUpperCase();
  await openReviewHousehold(page, ["Mia"], bankDay);
  await createCatalogReward(page, "Movie night", "5");
  await awardStars(page, "Mia", "12", "Helped with dinner");
  await openManagementPage(page, "Manage");

  const reminder = page.getByRole("article", {
    name: /Bank Day due for Mia|Bank Day overdue for Mia/,
  });
  await expect(reminder).toBeVisible();
  await reminder.getByRole("button", { name: "Review Mia" }).click();

  const sheet = page.getByRole("dialog", { name: "Bank Day for Mia" });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Stars earned" })).toBeVisible();
  await expect(sheet.getByText("+12 Stars")).toBeVisible();
  await expect(
    sheet.getByRole("heading", { name: "Pending Redemptions" }),
  ).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Current Stars" })).toBeVisible();
  await expect(
    sheet.getByRole("heading", { name: "Upcoming Catalog changes" }),
  ).toBeVisible();

  const redeem = sheet.getByRole("button", { name: "Redeem" });
  await expect(redeem).toBeDisabled();
  await sheet.getByLabel("We reviewed Stars earned.").check();
  await sheet.getByLabel("We reviewed pending Redemptions.").check();
  await sheet
    .getByLabel("We reviewed Available and Reserved Stars.")
    .check();
  await sheet.getByLabel("We reviewed upcoming Catalog changes.").check();
  await expect(redeem).toBeEnabled();
  await redeem.click();

  const redemptionSheet = page.getByRole("dialog", { name: "Redeem for Mia" });
  await expect(redemptionSheet).toBeVisible();
  await page.context().setOffline(true);
  await redemptionSheet
    .getByRole("group", { name: "Movie night Catalog Reward" })
    .getByRole("button", { name: "Redeem for 5 Stars" })
    .click();
  await expect(redemptionSheet).toHaveCount(0);
  await expect(
    page.getByText("Redeem Movie night for Mia and complete Bank Day — Tentative"),
  ).toBeVisible();

  await page.context().setOffline(false);
  await expect(sheet).toHaveCount(0);
  await expect(reminder).toHaveCount(0);
  await expect(
    page.getByRole("status").getByText("Bank Day completed for Mia."),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByRole("heading", { name: "Needs your attention" })).toBeVisible();
  await expect(reminder).toHaveCount(0);
  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(card.locator(".available-stars")).toContainText("7 Stars");
  await expect(card.getByText("Reserved Stars: 5")).toBeVisible();

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await test.step("Audit Home after Bank Day completion", async () => {
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations).toEqual([]);
    await page.screenshot({
      fullPage: true,
      path: testInfo.outputPath("bank-day-complete.png"),
    });
  }, { timeout: auditTimeout });
});

async function awardStars(
  page: import("@playwright/test").Page,
  childName: string,
  amount: string,
  note: string,
) {
  const card = page.getByRole("article", { name: `${childName} Child Profile` });
  await card.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill(amount);
  await page.getByLabel("Short note").fill(note);
  await page.getByRole("button", { name: `Award ${amount} Stars` }).click();
  await expect(page.getByText(`${amount} Stars awarded to ${childName}.`, { exact: true })).toBeVisible();
}
