import { expect, test } from "@playwright/test";

import { openReviewHousehold } from "../support/review-browser";

test.use({ serviceWorkers: "block" });

for (const outcome of ["escape", "close", "accepted", "reviewed", "tentative"] as const) {
  test(`Star Award returns focus to the selected child's action after ${outcome}`, async ({ page, context }) => {
    await openReviewHousehold(page, ["Mia", "Leo"]);
    const card = page.getByRole("article", { name: "Leo Child Profile" });
    const opener = card.getByRole("link", { name: "Award stars" });
    await opener.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Award stars to Leo" });
    await expect(sheet.getByLabel("Star amount")).toBeFocused();

    try {
      if (outcome === "escape") {
        await page.keyboard.press("Escape");
      } else if (outcome === "close") {
        await sheet.getByRole("button", { name: "Close Star Award" }).click();
      } else {
        const amount = outcome === "reviewed" ? 25 : 8;
        await sheet.getByLabel("Star amount").fill(String(amount));
        await sheet.getByLabel("Short note").fill("Helped set the table");
        if (outcome === "tentative") await context.setOffline(true);
        if (outcome === "reviewed") {
          await sheet.getByRole("button", { name: "Review 25-star award" }).click();
          const review = page.getByRole("alertdialog", { name: "Review 25-star award for Leo" });
          await review.getByRole("button", { name: "Confirm 25-star award" }).click();
          await expect(review).toHaveCount(0);
        } else {
          await sheet.getByRole("button", { name: "Award 8 Stars", exact: true }).click();
        }
        if (outcome === "accepted" || outcome === "reviewed") {
          await expect(card.getByText(`${amount} Stars`, { exact: true })).toBeVisible();
        }
      }
      await expect(sheet).toHaveCount(0);
      await expect(opener).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(sheet.getByLabel("Star amount")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(opener).toBeFocused();
    } finally {
      if (outcome === "tentative") await context.setOffline(false);
    }
  });
}

test("A directly opened Star Award returns focus to its child's action when dismissed", async ({ page }) => {
  await openReviewHousehold(page, ["Mia", "Leo"]);
  const opener = page.getByRole("article", { name: "Leo Child Profile" })
    .getByRole("link", { name: "Award stars" });
  const href = await opener.getAttribute("href");
  expect(href).toBeTruthy();
  await page.goto(href!);
  const sheet = page.getByRole("dialog", { name: "Award stars to Leo" });
  await expect(sheet.getByLabel("Star amount")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();
});
