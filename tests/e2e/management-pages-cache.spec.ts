import { expect } from "@playwright/test";

import { offlineTest } from "../support/offline-browser";
import { openManagementPage } from "../support/management-browser";
import { openReviewHousehold } from "../support/review-browser";

offlineTest(
  "Manage saves its management pages before their first offline visit",
  async ({ page, originConnection }) => {
    const householdId = await openReviewHousehold(page, ["Mia"]);
    await openManagementPage(page, "Manage");
    await expect
      .poll(
        () =>
          page.evaluate(async (id) => {
            const cache = await caches.open("thrive-bank-authorized-v1");
            const saved = await Promise.all(
              ["/home/catalog", "/home/child-profiles"].map((path) =>
                cache.match(`${path}?household=${id}`),
              ),
            );
            return saved.every(Boolean);
          }, householdId),
        { timeout: 10_000 },
      )
      .toBe(true);
    originConnection.setOffline(true);
    await openManagementPage(page, "Child Profiles");
    await expect(page.getByLabel("Child display name")).toBeEnabled();
    await openManagementPage(page, "Catalog");
    await expect(page.getByLabel("Catalog Reward name")).toBeEnabled();
    await expect(page).toHaveURL(
      `${originConnection.url}/home/catalog?household=${householdId}`,
    );
  },
);

offlineTest(
  "Saved management pages reopen offline and reconcile a Child Profile creation",
  async ({ page, originConnection }) => {
    const householdId = await openReviewHousehold(page, ["Mia"]);
    for (const destination of ["Catalog", "Child Profiles"] as const) {
      await openManagementPage(page, destination);
      await expect
        .poll(() =>
          page.evaluate(async () => {
            if (!navigator.serviceWorker.controller) return false;
            const cache = await caches.open("thrive-bank-authorized-v1");
            return Boolean(await cache.match(location.href));
          }),
        )
        .toBe(true);
    }
    originConnection.setOffline(true);
    await page.reload();
    await expect(page.getByLabel("Child display name")).toBeEnabled();
    await page.getByLabel("Child display name").fill("Leo");
    await page
      .getByRole("button", { name: "Create Leo Child Profile" })
      .click();
    const leo = page.getByRole("article", {
      name: "Leo Child Profile",
      exact: true,
    });
    await expect(
      page.getByText("Create Child Profile Leo — Tentative"),
    ).toBeVisible();
    await page.goto(`/home/catalog?household=${householdId}`);
    await expect(page.getByLabel("Catalog Reward name")).toBeEnabled();
    await expect(page.getByLabel("Child display name")).toHaveCount(0);
    await page.goto(`/home/child-profiles?household=${householdId}`);
    await expect(
      page.getByText("Create Child Profile Leo — Tentative"),
    ).toBeVisible();
    await expect(leo.getByText("Tentative Child Profile")).toBeVisible();
    originConnection.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(
      page.getByText("Create Child Profile Leo — Tentative"),
    ).toHaveCount(0);
    await expect(leo).toBeVisible();
    await page.reload();
    await expect(leo).toBeVisible();
  },
);
