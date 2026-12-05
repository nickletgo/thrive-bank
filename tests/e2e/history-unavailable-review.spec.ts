import { expect } from "@playwright/test";

import { offlineTest } from "../support/offline-browser";

offlineTest("unsaved offline History explains unavailability without claiming an empty ledger", async ({
  page,
  originConnection,
}, testInfo) => {
  const email = `history-design-${testInfo.project.name}-${Date.now()}@example.com`;
  await page.goto("/");
  await page.getByLabel("Guardian email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByLabel("Six-digit code")).toBeVisible();
  const delivery = await page.request.get(`/api/test/email-code?email=${encodeURIComponent(email)}`);
  expect(delivery.ok()).toBe(true);
  await page.getByLabel("Six-digit code").fill((await delivery.json()).code);
  await page.getByRole("button", { name: "Enter Thrive Bank" }).click();
  await expect(page.getByRole("heading", { name: "Set up your Household" })).toBeVisible();

  const householdResponse = await page.request.post("/api/v1/households", {
    data: {
      name: "Willow Household",
      timeZone: "America/Los_Angeles",
      bankDay: "SATURDAY",
      currency: "USD",
      conversionRate: { stars: 3, minorUnits: 100 },
      awardWarningThreshold: 25,
    },
  });
  expect(householdResponse.ok()).toBe(true);
  const { data: { household } } = await householdResponse.json();
  for (const displayName of ["Mia", "Noah"]) {
    const response = await page.request.post(`/api/v1/households/${household.id}/child-profiles`, {
      data: { displayName },
    });
    expect(response.ok()).toBe(true);
  }
  await page.goto(`/home?household=${household.id}`);
  const noah = page.getByRole("article", { name: "Noah Child Profile" });
  await noah.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill("6");
  await page.getByLabel("Short note").fill("Put away the books");
  await page.getByRole("button", { name: "Award 6 Stars", exact: true }).click();
  await expect(noah.locator(".available-stars")).toContainText("6 Stars");
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "History" }).click();
  await expect(page.getByText("No Ledger Entries yet.")).toBeVisible();
  await expect.poll(() => page.evaluate(() =>
    Object.keys(localStorage).some((key) => key.endsWith(":history")),
  )).toBe(true);
  await expect.poll(() => page.evaluate(async () =>
    Boolean(await (await caches.open("thrive-bank-authorized-v1")).match(location.href)),
  )).toBe(true);

  originConnection.setOffline(true);
  await page.reload();
  await expect(page.getByText("Offline History. Uses the last saved Household view."))
    .toBeVisible();
  await page.getByRole("tab", { name: "Noah" }).click();
  const alert = page.locator("main").getByRole("alert");
  await expect(alert).toHaveText(
    "History needs a connection. Reconnect and retry History.",
  );
  await expect(page.getByText("History unavailable", { exact: true })).toBeVisible();
  await expect(page.getByText("Complete history", { exact: true })).toHaveCount(0);
  await expect(page.getByText("No Ledger Entries yet.")).toHaveCount(0);
  const retry = page.getByRole("button", { name: "Retry History" });
  await retry.click();
  await expect(alert).toHaveText(
    "History needs a connection. Reconnect and retry History.",
  );
  await expect(page.getByText("No Ledger Entries yet.")).toHaveCount(0);

  originConnection.setOffline(false);
  await retry.click();
  await expect(page.getByText("Put away the books")).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect(page.getByText("Complete history", { exact: true })).toBeVisible();
  await expect(page.getByText("No Ledger Entries yet.")).toHaveCount(0);
  await expect(retry).toHaveCount(0);
});
