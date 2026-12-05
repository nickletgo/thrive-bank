import { expect } from "@playwright/test";

import { offlineTest } from "../support/offline-browser";
import { openReviewHousehold } from "../support/review-browser";

offlineTest("a foreground award does not wait for a stalled background read while online", async ({
  page, originConnection,
}) => {
  await openReviewHousehold(page, ["Mia"]);
  await page.waitForLoadState("networkidle");
  const backgroundRead = originConnection.holdNextResponse("/changes");
  try {
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await backgroundRead.started;
    const child = page.getByRole("article", { name: "Mia Child Profile" });
    await child.getByRole("link", { name: "Award stars" }).click();
    await page.getByLabel("Star amount").fill("5");
    await page.getByLabel("Short note").fill("Helped while online");
    await page.getByRole("button", { name: "Award 5 Stars" }).click();
    await expect(child.locator(".available-stars")).toContainText("Available Stars5 Stars");
    await expect(child.getByText("Tentative Stars: 5")).toHaveCount(0);
  } finally {
    backgroundRead.release();
  }
});

offlineTest("reconnecting sends a new award without waiting for a stalled previous connection", async ({
  page, originConnection,
}) => {
  await openReviewHousehold(page, ["Mia"]);
  await page.waitForLoadState("networkidle");
  const staleRead = originConnection.holdNextResponse("/changes");
  try {
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await staleRead.started;
    originConnection.setOffline(true);
    const child = page.getByRole("article", { name: "Mia Child Profile" });
    await child.getByRole("link", { name: "Award stars" }).click();
    await page.getByLabel("Star amount").fill("5");
    await page.getByLabel("Short note").fill("Helped while disconnected");
    await page.getByRole("button", { name: "Award 5 Stars" }).click();
    await expect(child.getByText("Tentative Stars: 5")).toBeVisible();
    originConnection.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(child.locator(".available-stars")).toContainText("Available Stars5 Stars");
    await expect(child.getByText("Tentative Stars: 5")).toHaveCount(0);
  } finally {
    staleRead.release();
  }
});
