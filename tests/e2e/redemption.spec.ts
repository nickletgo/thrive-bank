import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { openManagementPage } from "../support/management-browser";
import {
  createReviewCatalogReward as createCatalogReward,
  createReviewChildProfile as createChildProfile,
  createReviewHousehold as createHousehold,
  signInReviewGuardian as signIn,
} from "../support/review-browser";

import { nextHouseholdBankDay } from "../support/household-time";

test("Guardian reserves a Redemption, sees it pending prominently, and fulfills it with a note", async ({
  page,
}, testInfo) => {
  const email = `redemption-fulfill-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household", nextHouseholdBankDay());
  await createChildProfile(page, "Mia");
  await createCatalogReward(page, "Movie night", "12");
  await awardStars(page, "Mia", "20", "Chores");

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await card.getByRole("link", { name: "Redeem" }).click();
  const sheet = page.getByRole("dialog", { name: "Redeem for Mia" });
  await expect(sheet).toBeVisible();
  await expect(
    page.getByRole("status").getByText("Redeem for Mia"),
  ).toBeVisible();
  await expect(
    sheet.getByRole("group", { name: "Movie night Catalog Reward" }),
  ).toContainText("12 Stars");
  await sheet
    .getByRole("group", { name: "Movie night Catalog Reward" })
    .getByRole("button", { name: "Redeem for 12 Stars" })
    .click();

  await expect(sheet).toHaveCount(0);
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars8 Stars",
  );
  await expect(card.getByText("Reserved Stars: 12")).toBeVisible();

  await openManagementPage(page, "Manage");
  await expect(
    page.getByRole("heading", { name: "Needs your attention" }),
  ).toBeVisible();
  const pending = page.getByRole("article", {
    name: "Movie night pending Redemption for Mia",
  });
  await expect(pending).toBeVisible();
  await expect(
    page.getByText("No overdue Bank Days or pending Redemptions."),
  ).toHaveCount(0);

  await pending.getByRole("button", { name: "Mark fulfilled" }).click();
  const fulfillDialog = page.getByRole("alertdialog", {
    name: "Mark Movie night fulfilled for Mia",
  });
  await expect(fulfillDialog).toBeVisible();
  await fulfillDialog.getByLabel("Optional note").fill("Loved it!");
  await fulfillDialog
    .getByRole("button", { name: "Confirm fulfillment" })
    .click();

  await expect(fulfillDialog).toHaveCount(0);
  await expect(pending).toHaveCount(0);
  await expect(
    page.getByText("No overdue Bank Days or pending Redemptions."),
  ).toBeVisible();
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars8 Stars",
  );
  await expect(card.getByText(/Reserved Stars/)).toHaveCount(0);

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
    path: testInfo.outputPath("redemption-fulfilled.png"),
  });
});

test("Guardian cancels a pending Redemption with a required reason and releases the Reserved Stars", async ({
  page,
}, testInfo) => {
  const email = `redemption-cancel-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Leo");
  await createCatalogReward(page, "Extra screen time", "6");
  await awardStars(page, "Leo", "10", "Chores");

  const card = page.getByRole("article", { name: "Leo Child Profile" });
  await card.getByRole("link", { name: "Redeem" }).click();
  const sheet = page.getByRole("dialog", { name: "Redeem for Leo" });
  await sheet
    .getByRole("group", { name: "Extra screen time Catalog Reward" })
    .getByRole("button", { name: "Redeem for 6 Stars" })
    .click();
  await expect(sheet).toHaveCount(0);

  await openManagementPage(page, "Manage");
  const pending = page.getByRole("article", {
    name: "Extra screen time pending Redemption for Leo",
  });
  await pending.getByRole("button", { name: "Cancel" }).click();
  const cancelDialog = page.getByRole("alertdialog", {
    name: "Cancel Extra screen time for Leo",
  });
  await expect(cancelDialog).toBeVisible();

  const confirmButton = cancelDialog.getByRole("button", {
    name: "Confirm cancellation",
  });
  await expect(confirmButton).toBeDisabled();
  await cancelDialog.getByLabel("Reason").fill("Changed their mind");
  await expect(confirmButton).toBeEnabled();
  await confirmButton.click();

  await expect(cancelDialog).toHaveCount(0);
  await expect(pending).toHaveCount(0);
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars10 Stars",
  );
  await expect(card.getByText(/Reserved Stars/)).toHaveCount(0);
});

test("Guardian sees an unaffordable Catalog Reward marked as needing more Stars", async ({
  page,
}, testInfo) => {
  const email = `redemption-unaffordable-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Noah");
  await createCatalogReward(page, "New bike", "40");
  await awardStars(page, "Noah", "5", "Small chore");

  const card = page.getByRole("article", { name: "Noah Child Profile" });
  await card.getByRole("link", { name: "Redeem" }).click();
  const sheet = page.getByRole("dialog", { name: "Redeem for Noah" });
  const rewardGroup = sheet.getByRole("group", {
    name: "New bike Catalog Reward",
  });
  await expect(rewardGroup).toContainText("Needs 35 more Stars");
  await expect(
    rewardGroup.getByRole("button", { name: "Not enough Stars" }),
  ).toBeDisabled();

  expect(
    await new AxeBuilder({ page }).analyze().then((result) => result.violations),
  ).toEqual([]);
});

test("Guardian reviews and confirms a Purchase Contribution and understands a rejected one", async ({
  page,
}, testInfo) => {
  const email = `purchase-contribution-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "20", "Chores");

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await card.getByRole("link", { name: "Redeem" }).click();
  const redemptionSheet = page.getByRole("dialog", { name: "Redeem for Mia" });
  await redemptionSheet
    .getByRole("button", { name: "Purchase Contribution" })
    .click();

  const contributionSheet = page.getByRole("dialog", {
    name: "Purchase Contribution for Mia",
  });
  await contributionSheet.getByLabel("Item description").fill("Art supplies");
  await contributionSheet.getByLabel("Item price").fill("10.00");
  await contributionSheet.getByLabel("Star amount").fill("12");
  await contributionSheet
    .getByRole("button", { name: "Review Purchase Contribution" })
    .click();

  const review = page.getByRole("alertdialog", {
    name: "Review Purchase Contribution for Mia",
  });
  await expect(review).toContainText("12 Stars");
  await expect(review).toContainText("$4.00");
  await expect(review).toContainText("$10.00");
  await expect(review).toContainText("$6.00");
  await review
    .getByRole("button", { name: "Confirm 12-star contribution" })
    .click();

  await expect(review).toHaveCount(0);
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars8 Stars",
  );
  await expect(
    page.getByText("12 Stars contributed toward Art supplies for Mia."),
  ).toBeVisible();
  await openManagementPage(page, "Manage");
  await expect(
    page.getByRole("article", { name: /pending Redemption for Mia/ }),
  ).toHaveCount(0);

  await page.getByRole("link", { name: "Home", exact: true }).click();
  await card.getByRole("link", { name: "Redeem" }).click();
  await page
    .getByRole("button", { name: "Purchase Contribution" })
    .click();
  const rejected = page.getByRole("dialog", {
    name: "Purchase Contribution for Mia",
  });
  await rejected.getByLabel("Item description").fill("Small toy");
  await rejected.getByLabel("Item price").fill("1.00");
  await rejected.getByLabel("Star amount").fill("6");
  await rejected
    .getByRole("button", { name: "Review Purchase Contribution" })
    .click();
  await expect(
    page.getByRole("alert").getByText(/cannot exceed the item price/i),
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
    path: testInfo.outputPath("purchase-contribution-rejected.png"),
  });
});

test("Guardian sees an offline Purchase Contribution as Tentative until synchronization accepts it", async ({
  context,
  page,
}, testInfo) => {
  const email = `offline-contribution-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await awardStars(page, "Mia", "20", "Chores");

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await context.setOffline(true);
  await card.getByRole("link", { name: "Redeem" }).click();
  await page
    .getByRole("button", { name: "Purchase Contribution" })
    .click();
  const contributionSheet = page.getByRole("dialog", {
    name: "Purchase Contribution for Mia",
  });
  await contributionSheet.getByLabel("Item description").fill("Art supplies");
  await contributionSheet.getByLabel("Item price").fill("10.00");
  await contributionSheet.getByLabel("Star amount").fill("6");
  await contributionSheet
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
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars20 Stars",
  );

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(
    page.getByText(
      "Contribute 6 Stars toward Art supplies for Mia — Tentative",
    ),
  ).toHaveCount(0);
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars14 Stars",
  );
});

test("Guardian sees an offline Redemption as Tentative until synchronization accepts or rejects it", async ({
  context,
  page,
}, testInfo) => {
  const email = `offline-redemption-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await createCatalogReward(page, "Movie night", "12");
  await createCatalogReward(page, "Choose dessert", "5");
  await awardStars(page, "Mia", "20", "Chores");

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await context.setOffline(true);
  await card.getByRole("link", { name: "Redeem" }).click();
  await page
    .getByRole("group", { name: "Movie night Catalog Reward" })
    .getByRole("button", { name: "Redeem for 12 Stars" })
    .click();
  await expect(
    page.getByText("Redeem Movie night for Mia — Tentative"),
  ).toBeVisible();
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars20 Stars",
  );
  await expect(card.getByText(/Reserved Stars/)).toHaveCount(0);

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(
    page.getByText("Redeem Movie night for Mia — Tentative"),
  ).toHaveCount(0);
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars8 Stars",
  );
  await expect(card.getByText("Reserved Stars: 12")).toBeVisible();
  if (testInfo.project.name !== "mobile-chrome") {
    return;
  }

  await page.route("**/commands", async (route) => {
    const request = route.request().postDataJSON() as {
      commands: Array<{ commandId: string }>;
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: {
          outcomes: request.commands.map((command) => ({
            commandId: command.commandId,
            status: "REJECTED",
            error: {
              code: "REDEMPTION_REJECTED",
              message: "This Tentative Action is no longer valid.",
            },
          })),
          cursor: "djI6MDow",
        },
      }),
    });
  });
  await context.setOffline(true);
  await card.getByRole("link", { name: "Redeem" }).click();
  await page
    .getByRole("group", { name: "Choose dessert Catalog Reward" })
    .getByRole("button", { name: "Redeem for 5 Stars" })
    .click();
  await expect(
    page.getByText("Redeem Choose dessert for Mia — Tentative"),
  ).toBeVisible();

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(
    page.getByText(
      "Redeem Choose dessert for Mia — Rejected: This Tentative Action is no longer valid.",
    ),
  ).toBeVisible();
});

async function awardStars(
  page: import("@playwright/test").Page,
  childName: string,
  amount: string,
  note: string,
) {
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  const card = page.getByRole("article", { name: `${childName} Child Profile` });
  await card.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill(amount);
  await page.getByLabel("Short note").fill(note);
  await page.getByRole("button", { name: `Award ${amount} Stars` }).click();
  await expect(card.getByText(`${amount} Stars`)).toBeVisible();
}
