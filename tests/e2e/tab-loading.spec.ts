import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { openReviewHousehold } from "../support/review-browser";
import { openManagementPage } from "../support/management-browser";

test.use({ serviceWorkers: "block" });

test("Tab switches show immediate loading feedback until delayed navigation completes", async ({
  page,
}, testInfo) => {
  await openReviewHousehold(page, ["Mia"]);
  const navigation = page.getByRole("navigation", {
    name: "Primary navigation",
  });
  for (const destination of ["Manage", "History", "Home"]) {
    let release!: () => void;
    const response = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname.startsWith("/home"),
      async (route) => {
        if (route.request().headers().rsc === "1") await response;
        await route.continue();
      },
    );
    try {
      const link = navigation.getByRole("link", {
        name: destination,
        exact: true,
      });
      await link.focus();
      await page.keyboard.press("Enter");
      const loading = page.getByRole("status", {
        name: `Loading ${destination}`,
      });
      await expect(loading).toBeVisible();
      await expect(navigation).toBeVisible();
      expect(
        (await new AxeBuilder({ page }).include(".tab-loading").analyze())
          .violations,
      ).toEqual([]);
      if (destination === "Manage") {
        const viewport = page.viewportSize()!;
        for (const width of [375, 768]) {
          await page.setViewportSize({ width, height: 900 });
          expect(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= innerWidth,
            ),
          ).toBe(true);
          const loadingBox = await loading.boundingBox();
          const navigationBox = await navigation.boundingBox();
          expect(loadingBox!.y + loadingBox!.height).toBeLessThanOrEqual(
            navigationBox!.y,
          );
          await page.screenshot({
            path: testInfo.outputPath(`loading-manage-${width}.png`),
          });
        }
        await page.emulateMedia({ reducedMotion: "reduce" });
        await expect
          .poll(() =>
            page
              .locator(".tab-loading-spinner")
              .evaluate(
                (element) =>
                  element
                    .getAnimations()
                    .filter((animation) => animation.playState === "running")
                    .length,
              ),
          )
          .toBe(0);
        await expect(loading).toBeVisible();
        await page.setViewportSize(viewport);
      }
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
    }
    await expect(
      navigation.getByRole("link", { name: destination, exact: true }),
    ).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".tab-loading")).toHaveCount(0);
  }
});

test("A newer tab switch dismisses the superseded loading screen", async ({
  page,
}) => {
  await openReviewHousehold(page, ["Mia"]);
  const navigation = page.getByRole("navigation", {
    name: "Primary navigation",
  });
  let release!: () => void;
  const response = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(
    (url) => url.pathname === "/home/history",
    async (route) => {
      await response;
      await route.continue();
    },
  );
  try {
    await navigation
      .getByRole("link", { name: "History", exact: true })
      .click();
    await expect(
      page.getByRole("status", { name: "Loading History" }),
    ).toBeVisible();
    await navigation.getByRole("link", { name: "Manage", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Manage", exact: true }),
    ).toBeVisible();
    await expect(page.locator(".tab-loading")).toHaveCount(0);
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect(
    page.getByRole("heading", { name: "Manage", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".tab-loading")).toHaveCount(0);
});

test("Tab links remain usable without JavaScript", async ({
  page,
  browser,
}) => {
  const householdId = await openReviewHousehold(page, ["Mia"]);
  const context = await browser.newContext({
    javaScriptEnabled: false,
    serviceWorkers: "block",
    storageState: await page.context().storageState(),
  });
  try {
    const nativePage = await context.newPage();
    await nativePage.goto(
      new URL(`/home?household=${householdId}`, page.url()).href,
    );
    await nativePage
      .getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: "Manage", exact: true })
      .click();
    await expect(
      nativePage.getByRole("heading", { name: "Manage", exact: true }),
    ).toBeVisible();
    await expect(nativePage.locator(".tab-loading")).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test("Management setup waits for an existing tab transition before selecting its destination", async ({ page }) => {
  const householdId = await openReviewHousehold(page, []);
  await page.goto(`/home/child-profiles?household=${householdId}`);
  await expect(page.getByRole("heading", { name: "Child Profiles", level: 1 })).toBeVisible();
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route(
    (url) => url.pathname === "/home" && url.searchParams.get("tab") === "manage",
    async (route) => {
      if (route.request().headers().rsc === "1") await pending;
      await route.continue();
    },
  );
  try {
    await page.getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: "Manage", exact: true }).click();
    await expect(page.getByRole("status", { name: "Loading Manage" })).toBeVisible();
    const destination = openManagementPage(page, "Child Profiles");
    release();
    await destination;
    await expect(page.locator(".tab-loading")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Child Profiles", level: 1 })).toBeVisible();
    await page.getByLabel("Child display name").fill("Mia");
    await expect(page.getByRole("button", { name: "Create Mia Child Profile" })).toBeEnabled();
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});
