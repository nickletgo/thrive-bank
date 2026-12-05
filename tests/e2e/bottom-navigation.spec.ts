import { expect, test, type Page } from "@playwright/test";

import { openReviewHousehold } from "../support/review-browser";

async function expectNavigationAtBottom(page: Page) {
  const navigation = page.getByRole("navigation", {
    name: "Primary navigation",
  });
  await expect.poll(() => navigation.evaluate((element) =>
    Math.abs(element.getBoundingClientRect().bottom - innerHeight),
  )).toBeLessThanOrEqual(1);
  expect(await navigation.getByRole("link").evaluateAll((links) =>
    links.every((link) => {
      const rect = link.getBoundingClientRect();
      return rect.width >= 44 && rect.height >= 44 &&
        rect.left >= 0 && rect.right <= innerWidth;
    }),
  )).toBe(true);
}

test("Bottom navigation stays at the screen bottom on short Home and History pages", async ({
  page,
}, testInfo) => {
  await openReviewHousehold(page, ["Mia"]);
  await page.evaluate(() => document.fonts.ready);
  await expectNavigationAtBottom(page);
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "History", exact: true }).click();
  await expect(page.getByRole("heading", { name: "History", exact: true }))
    .toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({
    path: testInfo.outputPath("short-history.png"),
  });
  await expectNavigationAtBottom(page);
});

test("Bottom navigation stays visible while Manage scrolls without covering its last control", async ({
  page,
}, testInfo) => {
  await openReviewHousehold(page, ["Mia"]);
  const navigation = page.getByRole("navigation", {
    name: "Primary navigation",
  });
  await navigation.getByRole("link", { name: "Manage", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Manage", exact: true }))
    .toBeVisible();
  await expectNavigationAtBottom(page);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expectNavigationAtBottom(page);
  const lastControl = page.locator(".home-screen button:visible").last();
  await lastControl.focus();
  await expect(lastControl).toBeFocused();
  const controlBox = await lastControl.boundingBox();
  const navigationBox = await navigation.boundingBox();
  expect(controlBox).not.toBeNull();
  expect(navigationBox).not.toBeNull();
  expect(controlBox!.y + controlBox!.height).toBeLessThanOrEqual(navigationBox!.y);
  await page.screenshot({
    path: testInfo.outputPath("manage-scrolled.png"),
  });
  await navigation.getByRole("link", { name: "Home", exact: true }).click();
  await expect(page.getByRole("article", { name: "Mia Child Profile" }))
    .toBeVisible();
  await expectNavigationAtBottom(page);
});
