import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { openManagementPage } from "../support/management-browser";
import {
  createReviewCatalogReward as createCatalogReward,
  createReviewChildProfile as createChildProfile,
  createReviewHousehold as createHousehold,
  openReviewHousehold,
  signInReviewGuardian as signIn,
} from "../support/review-browser";

test("Guardian corrects a mistaken Star Award and sees the original entry and its Correction together in History", async ({
  page,
}, testInfo) => {
  const email = `correction-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "10", "Mistaken award");

  await page.getByRole("link", { name: "History", exact: true }).click();

  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  const summary = page.locator(".history-child-summary");
  await expect(summary).toContainText("Mia");
  await expect(summary).toContainText("10 Stars");

  const originalItem = page
    .locator(".history-item")
    .filter({ hasText: "Mistaken award" });
  await expect(originalItem).toBeVisible();
  await expect(originalItem).toContainText("+10 ★");

  await originalItem.getByRole("button", { name: "Correct" }).click();
  const sheet = page.getByRole("alertdialog", {
    name: /Correct .Mistaken award. for Mia/,
  });
  await expect(sheet).toBeVisible();

  const confirmButton = sheet.getByRole("button", {
    name: "Confirm correction",
  });
  await expect(confirmButton).toBeDisabled();
  await sheet.getByLabel("Reason").fill("Awarded the wrong child by mistake");
  await expect(confirmButton).toBeEnabled();
  await confirmButton.click();

  await expect(sheet).toHaveCount(0);
  await expect(summary).toContainText("0 Stars");

  await expect(originalItem).toBeVisible();
  await expect(originalItem).toContainText("Corrected");
  await expect(originalItem.getByRole("button", { name: "Correct" })).toHaveCount(
    0,
  );

  const correctionItem = page
    .locator(".history-item")
    .filter({ hasText: "Awarded the wrong child by mistake" });
  await expect(correctionItem).toBeVisible();
  await expect(correctionItem).toContainText("-10 ★");
  await expect(correctionItem).toContainText("Corrects a Award of 10 Stars");

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  const undersizedControls = await page
    .locator("main button, main input, main select, main a")
    .evaluateAll((controls) =>
      controls.flatMap((control) => {
        const box = control.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44
          ? []
          : [`${control.tagName}:${control.textContent}:${box.width}x${box.height}`];
      }),
    );
  expect(undersizedControls).toEqual([]);
  expect(
    await new AxeBuilder({ page }).analyze().then((result) => result.violations),
  ).toEqual([]);
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("correction-history.png"),
  });
});

test("Guardian records an Error Acknowledgment with no Star effect when a Correction cannot safely reverse Stars", async ({
  page,
}) => {
  await openReviewHousehold(page, ["Leo"]);
  await createCatalogReward(page, "Movie night", "10");
  await awardStars(page, "Leo", "10", "Mistaken award");

  const card = page.getByRole("article", { name: "Leo Child Profile" });
  await card.getByRole("link", { name: "Redeem" }).click();
  const redemptionSheet = page.getByRole("dialog", { name: "Redeem for Leo" });
  await redemptionSheet
    .getByRole("group", { name: "Movie night Catalog Reward" })
    .getByRole("button", { name: "Redeem for 10 Stars" })
    .click();
  await expect(redemptionSheet).toHaveCount(0);

  await openManagementPage(page, "Manage");
  const pending = page.getByRole("article", {
    name: "Movie night pending Redemption for Leo",
  });
  await pending.getByRole("button", { name: "Mark fulfilled" }).click();
  const fulfillDialog = page.getByRole("alertdialog", {
    name: "Mark Movie night fulfilled for Leo",
  });
  await fulfillDialog
    .getByRole("button", { name: "Confirm fulfillment" })
    .click();
  await expect(fulfillDialog).toHaveCount(0);

  await page.getByRole("link", { name: "History", exact: true }).click();
  const originalItem = page
    .locator(".history-item")
    .filter({ hasText: "Mistaken award" });
  await originalItem.getByRole("button", { name: "Correct" }).click();
  const correctSheet = page.getByRole("alertdialog", {
    name: /Correct .Mistaken award. for Leo/,
  });
  await correctSheet.getByLabel("Reason").fill("Should never have happened");
  await correctSheet
    .getByRole("button", { name: "Confirm correction" })
    .click();

  await expect(
    correctSheet.getByText(/already fulfilled or spent/i),
  ).toBeVisible();
  await correctSheet
    .getByRole("button", { name: "Record an Error Acknowledgment instead" })
    .click();

  const ackSheet = page.getByRole("alertdialog", {
    name: /Acknowledge an error for .Mistaken award. for Leo/,
  });
  await expect(ackSheet).toBeVisible();
  await ackSheet
    .getByLabel("Reason")
    .fill("Cannot reverse — Stars already fulfilled");
  await ackSheet
    .getByRole("button", { name: "Confirm acknowledgment" })
    .click();
  await expect(ackSheet).toHaveCount(0);

  await expect(originalItem).toContainText("Acknowledged");
  const summary = page.locator(".history-child-summary");
  await expect(summary).toContainText("0 Stars");
});

test("Guardian switches between Child Profiles in History with touch targets and accessibility intact", async ({
  page,
}, testInfo) => {
  const email = `history-switch-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await createChildProfile(page, "Noah");
  await awardStars(page, "Mia", "8", "Chores");
  await awardStars(page, "Noah", "6", "Reading");

  await page.getByRole("link", { name: "History", exact: true }).click();

  const switcher = page.getByRole("tablist", { name: "Choose Child Profile" });
  await expect(switcher).toBeVisible();
  const miaTab = switcher.getByRole("tab", { name: "Mia" });
  const noahTab = switcher.getByRole("tab", { name: "Noah" });
  await miaTab.click();
  await expect(miaTab).toHaveAttribute("aria-selected", "true");
  const summary = page.locator(".history-child-summary");
  await expect(summary).toContainText("Mia");
  await expect(summary).toContainText("8 Stars");

  await noahTab.click();
  await expect(noahTab).toHaveAttribute("aria-selected", "true");
  await expect(summary).toContainText("Noah");
  await expect(summary).toContainText("6 Stars");

  const undersizedControls = await page
    .locator("main button, main input, main select, main a")
    .evaluateAll((controls) =>
      controls.flatMap((control) => {
        const box = control.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44
          ? []
          : [`${control.tagName}:${control.textContent}:${box.width}x${box.height}`];
      }),
    );
  expect(undersizedControls).toEqual([]);
  expect(
    await new AxeBuilder({ page }).analyze().then((result) => result.violations),
  ).toEqual([]);
});

test("Fixed bottom navigation lets a Guardian move between Home and History with correct active state and touch targets", async ({
  page,
}, testInfo) => {
  const email = `bottom-nav-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Home", exact: true }).click();

  await expect(page.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  await expect(nav).toBeVisible();
  const homeLink = nav.getByRole("link", { name: "Home" });
  const historyLink = nav.getByRole("link", { name: "History" });
  await expect(homeLink).toHaveAttribute("aria-current", "page");
  await expect(historyLink).not.toHaveAttribute("aria-current", "page");

  await historyLink.click();
  await expect(page.getByRole("heading", { name: "History" })).toBeVisible();
  const navOnHistory = page.getByRole("navigation", {
    name: "Primary navigation",
  });
  await expect(
    navOnHistory.getByRole("link", { name: "History" }),
  ).toHaveAttribute("aria-current", "page");
  await expect(
    navOnHistory.getByRole("link", { name: "Home" }),
  ).not.toHaveAttribute("aria-current", "page");
  await page.waitForLoadState("load");

  const undersizedNavLinks = await navOnHistory
    .getByRole("link")
    .evaluateAll((links) =>
      links.flatMap((link) => {
        const box = link.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44
          ? []
          : [`${link.textContent}:${box.width}x${box.height}`];
      }),
    );
  expect(undersizedNavLinks).toEqual([]);

  await navOnHistory.getByRole("link", { name: "Home" }).click();
  await expect(page.getByRole("heading", { name: "Guardian Home" })).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: "Home" }),
  ).toHaveAttribute("aria-current", "page");
  await page.waitForLoadState("load");

  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect(
    await new AxeBuilder({ page }).analyze().then((result) => result.violations),
  ).toEqual([]);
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
  await expect(card.getByText(`${amount} Stars`)).toBeVisible();
}
