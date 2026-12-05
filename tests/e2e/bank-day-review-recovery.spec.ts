import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

const failures = [
  {
    kind: "connection",
    message: "Bank Day review needs a connection. Reconnect and try again.",
  },
  {
    kind: "server",
    message: "The Bank Day review is temporarily unavailable.",
  },
  {
    kind: "invalid-response",
    message: "Bank Day review could not be read. Try again.",
  },
] as const;

for (const failure of failures) {
  test(`Guardian can retry Bank Day after ${failure.kind} failure`, async ({
    page,
  }) => {
    const email = `bank-day-recovery-${randomUUID()}@example.com`;
    const requested = await page.request.post("/api/v1/auth/code", {
      data: { email },
    });
    expect(requested.ok()).toBe(true);
    const delivery = await page.request.get(
      `/api/test/email-code?email=${encodeURIComponent(email)}`,
    );
    expect(delivery.ok()).toBe(true);
    const { code } = (await delivery.json()) as { code: string };
    const signIn = await page.request.post("/api/v1/auth/session", {
      data: { email, code },
    });
    expect(signIn.ok()).toBe(true);

    const bankDay = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      weekday: "long",
    })
      .format(new Date())
      .toUpperCase();
    const householdResponse = await page.request.post("/api/v1/households", {
      data: {
        name: "Rivera Household",
        timeZone: "America/Los_Angeles",
        bankDay,
        currency: "USD",
        conversionRate: { stars: 3, minorUnits: 100 },
        awardWarningThreshold: 25,
      },
    });
    expect(householdResponse.ok()).toBe(true);
    const household = (await householdResponse.json()) as {
      data: { household: { id: string } };
    };
    const householdId = household.data.household.id;
    const childResponse = await page.request.post(
      `/api/v1/households/${householdId}/child-profiles`,
      { data: { displayName: "Mia" } },
    );
    expect(childResponse.ok()).toBe(true);
    const child = (await childResponse.json()) as {
      data: { childProfile: { id: string } };
    };
    const reviewPath = `/api/v1/households/${householdId}/bank-days/${child.data.childProfile.id}`;
    const baseline = await page.request.get(reviewPath);
    expect(baseline.ok()).toBe(true);
    const reviewUrl = `**${reviewPath}`;
    await page.route(reviewUrl, async (route) => {
      if (failure.kind === "connection") {
        await route.abort("internetdisconnected");
      } else if (failure.kind === "server") {
        await route.fulfill({
          status: 503,
          json: {
            error: { code: "REVIEW_UNAVAILABLE", message: failure.message },
          },
        });
      } else {
        await route.fulfill({
          contentType: "application/json",
          body: "{",
        });
      }
    });

    await page.goto(`/home?household=${householdId}&tab=manage`);
    await page.getByRole("button", { name: "Review Mia" }).click();
    const sheet = page.getByRole("dialog", { name: "Bank Day for Mia" });
    const retry = sheet.getByRole("button", { name: "Retry review" });
    if (failure.kind === "connection") {
      await expect(sheet.getByText(
        "Offline review. Uses the last saved Household view.",
        { exact: true },
      )).toBeVisible();
      await expect(sheet.getByRole("heading", { name: "Star Award presets" }))
        .toHaveCount(0);
      await expect(sheet.getByRole("heading", { name: "Stars earned" }))
        .toBeVisible();
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      await page.unroute(reviewUrl);
      await sheet.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByRole("button", { name: "Review Mia" }).click();
    } else {
      await expect(sheet.getByRole("alert")).toHaveText(failure.message);
      await expect(sheet.getByText("Loading review…")).toHaveCount(0);
      await expect(retry).toBeVisible();
      await retry.focus();
      await page.keyboard.press("Tab");
      await expect(sheet.getByRole("button", { name: "Close", exact: true }))
        .toBeFocused();
      await page.unroute(reviewUrl);
      await retry.click();
    }
    await expect(sheet.getByRole("heading", { name: "Stars earned" }))
      .toBeVisible();
    await expect(sheet.getByRole("heading", { name: "Current Stars" }))
      .toBeVisible();
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Keep Stars" }))
      .toBeDisabled();
    await expect(sheet.getByRole("button", { name: "Redeem", exact: true }))
      .toBeDisabled();
    await expect(sheet.getByRole("checkbox")).toHaveCount(4);
  });
}
