import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { openManagementPage } from "../support/management-browser";
import {
  openReviewHousehold,
  seedReviewHousehold,
} from "../support/review-browser";

test.use({ serviceWorkers: "block" });

for (const destination of ["Manage", "Catalog", "Child Profiles"] as const) {
  test(`${destination} has a separate responsive and accessible management page`, async ({
    page,
  }, testInfo) => {
    const householdId = await openReviewHousehold(page, ["Mia"]);
    await openManagementPage(page, destination);
    if (destination === "Manage") {
      await expect(page.getByLabel("Child display name")).toHaveCount(0);
      await expect(page.getByLabel("Catalog Reward name")).toHaveCount(0);
      await expect(page.locator(".child-card")).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Delete Household", exact: true }),
      ).toBeVisible();
    } else {
      const path = destination === "Catalog" ? "catalog" : "child-profiles";
      await expect(page).toHaveURL(`/home/${path}?household=${householdId}`);
      await expect(
        page.getByLabel(
          destination === "Catalog"
            ? "Catalog Reward name"
            : "Child display name",
        ),
      ).toBeVisible();
      await expect(
        page.getByLabel(
          destination === "Catalog"
            ? "Child display name"
            : "Catalog Reward name",
        ),
      ).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Delete Household", exact: true }),
      ).toHaveCount(0);
      await expect(
        page.getByRole("link", { name: "Back to Manage", exact: true }),
      ).toBeVisible();
    }
    for (const width of [375, 768]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate(() => document.fonts.ready);
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true);
      const navigation = page.getByRole("navigation", {
        name: "Primary navigation",
      });
      expect(
        await navigation.evaluate((element) =>
          Math.abs(element.getBoundingClientRect().bottom - innerHeight),
        ),
      ).toBeLessThanOrEqual(1);
      expect(
        await page
          .locator("main a:visible, main button:visible, main input:visible")
          .evaluateAll((controls) =>
            controls.every((control) => {
              const rect = control.getBoundingClientRect();
              return rect.width >= 44 && rect.height >= 44;
            }),
          ),
      ).toBe(true);
      expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
      await page.screenshot({
        path: testInfo.outputPath(
          `${destination.toLowerCase().replaceAll(" ", "-")}-${width}.png`,
        ),
        fullPage: true,
      });
    }
    if (destination === "Child Profiles") {
      await page
        .getByRole("link", { name: "Back to Manage", exact: true })
        .click();
      await expect(page).toHaveURL(`/home?household=${householdId}&tab=manage`);
      await page.goBack();
      await expect(
        page.getByRole("heading", { name: "Child Profiles", level: 1 }),
      ).toBeVisible();
      await page.reload();
      await expect(page.getByLabel("Child display name")).toBeEnabled();
    }
  });
}

test("Child Profile creation, archival, and restoration persist across its page and Home", async ({
  page,
}) => {
  await openReviewHousehold(page, ["Mia"]);
  const mia = page.getByRole("article", {
    name: "Mia Child Profile",
    exact: true,
  });
  await mia.getByRole("link", { name: "Award stars" }).click();
  const award = page.getByRole("dialog", { name: "Award stars to Mia" });
  await award.getByLabel("Star amount").fill("7");
  await award.getByLabel("Short note").fill("Helped with dinner");
  await award
    .getByRole("button", { name: "Award 7 Stars", exact: true })
    .click();
  await expect(award).toHaveCount(0);
  await openManagementPage(page, "Child Profiles");
  await page.getByLabel("Child display name").fill("Leo");
  await page.getByRole("button", { name: "Create Leo Child Profile" }).click();
  await expect(
    page.getByRole("article", { name: "Leo Child Profile", exact: true }),
  ).toBeVisible();
  const management = page.getByRole("region", {
    name: "Manage Child Profiles",
  });
  await management
    .getByRole("button", { name: "Archive Mia", exact: true })
    .click();
  await expect(management.getByText("Mia is archived.")).toBeVisible();
  await page.reload();
  await management
    .getByRole("button", { name: "Restore Mia", exact: true })
    .click();
  await expect(mia.getByRole("button", { name: "Archive Mia" })).toBeEnabled();
  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Home", exact: true })
    .click();
  await expect(mia.locator(".available-stars")).toContainText("7 Stars");
  await expect(
    page.getByRole("article", { name: "Leo Child Profile", exact: true }),
  ).toBeVisible();
});

test("Catalog creation and scheduled prices persist across its page and Home", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  // Reproduce Safari's ICU separator difference on Linux browsers as well.
  await page.addInitScript(() => {
    const format = Object.getOwnPropertyDescriptor(
      Intl.DateTimeFormat.prototype,
      "format",
    )!;
    Object.defineProperty(Intl.DateTimeFormat.prototype, "format", {
      ...format,
      get() {
        const original = format.get!.call(this);
        return (value?: Date | number) =>
          original(value).replace(/, (?=\d{1,2}:)/, " at ");
      },
    });
  });
  await openReviewHousehold(page, ["Mia"]);
  await openManagementPage(page, "Catalog");
  await page.getByLabel("Catalog Reward name").fill("Movie night");
  await page.getByLabel("Catalog Reward price").fill("5");
  await page
    .getByRole("button", { name: "Create Movie night Catalog Reward" })
    .click();
  const reward = page.getByRole("article", {
    name: "Movie night Catalog Reward",
    exact: true,
  });
  await reward.getByLabel("New price").fill("6");
  await reward.getByRole("button", { name: "Schedule 6-star price" }).click();
  await expect(reward.getByText("Upcoming price: 6 Stars")).toBeVisible();
  await page.reload();
  await expect(reward.getByText("Upcoming price: 6 Stars")).toBeVisible();
  // The server-rendered effective date must hydrate unchanged in every engine.
  await expect(
    page.getByRole("button", { name: "Sign out", exact: true }),
  ).toBeEnabled();
  expect(pageErrors).toEqual([]);
  await page
    .getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Home", exact: true })
    .click();
  const mia = page.getByRole("article", {
    name: "Mia Child Profile",
    exact: true,
  });
  await mia.getByRole("link", { name: "Redeem" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Redeem for Mia" })
      .getByRole("group", { name: "Movie night Catalog Reward" }),
  ).toBeVisible();
});

test("Management page links and the Manage tab show loading during delayed transitions", async ({
  page,
}) => {
  await openReviewHousehold(page, ["Mia"]);
  await openManagementPage(page, "Manage");
  for (const destination of [
    "Catalog",
    "Manage",
    "Child Profiles",
    "Manage",
  ] as const) {
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      (url) => url.pathname.startsWith("/home"),
      async (route) => {
        if (route.request().headers().rsc === "1") await held;
        await route.continue();
      },
    );
    try {
      const link = page
        .getByRole("navigation", {
          name: destination === "Manage" ? "Primary navigation" : "Management",
        })
        .getByRole("link", { name: destination, exact: true });
      await link.focus();
      await page.keyboard.press("Enter");
      await expect(
        page.getByRole("status", { name: `Loading ${destination}` }),
      ).toBeVisible();
      await expect(link).toBeFocused();
      await expect(
        page.getByRole("navigation", { name: "Primary navigation" }),
      ).toBeVisible();
    } finally {
      release();
      await page.unrouteAll({ behavior: "wait" });
    }
    await expect(
      page.getByRole("heading", { name: destination, level: 1 }),
    ).toBeVisible();
    await expect(page.locator(".tab-loading")).toHaveCount(0);
  }
});

test("Management deep links preserve canonical selection and reject another Guardian's Household", async ({
  page,
  browser,
}) => {
  const householdId = await openReviewHousehold(page, ["Mia"]);
  for (const destination of ["catalog", "child-profiles"]) {
    await page.goto(`/home/${destination}`);
    await expect(page).toHaveURL(
      `/home/${destination}?household=${householdId}`,
    );
  }
  const foreignContext = await browser.newContext({
    baseURL: new URL(page.url()).origin,
  });
  try {
    const foreignPage = await foreignContext.newPage();
    const foreignHousehold = await openReviewHousehold(foreignPage, [
      "Private Profile",
    ]);
    for (const destination of ["catalog", "child-profiles"]) {
      await page.goto(`/home/${destination}?household=${foreignHousehold}`);
      await expect(page).toHaveURL(
        `/home?household=${householdId}&notice=unavailable`,
      );
      await expect(
        page.getByText("Private Profile", { exact: true }),
      ).toHaveCount(0);
    }
    const nativeContext = await browser.newContext({
      baseURL: new URL(page.url()).origin,
      storageState: await page.context().storageState(),
      javaScriptEnabled: false,
    });
    try {
      const nativePage = await nativeContext.newPage();
      await nativePage.goto(`/home?household=${householdId}&tab=manage`);
      await nativePage
        .getByRole("navigation", { name: "Management" })
        .getByRole("link", { name: "Catalog", exact: true })
        .click();
      await expect(nativePage).toHaveURL(
        `/home/catalog?household=${householdId}`,
      );
      await nativePage.getByRole("link", { name: "Back to Manage" }).click();
      await nativePage
        .getByRole("navigation", { name: "Management" })
        .getByRole("link", { name: "Child Profiles", exact: true })
        .click();
      await expect(nativePage).toHaveURL(
        `/home/child-profiles?household=${householdId}`,
      );
    } finally {
      await nativeContext.close();
    }
  } finally {
    await foreignContext.close();
  }
});

test("Management Household switching preserves its page and isolates selected data", async ({
  page,
}) => {
  const riveraId = await openReviewHousehold(page, ["Mia"]);
  const { householdId: cabinId } = await seedReviewHousehold(
    page,
    "Cabin Household",
    ["Leo"],
  );
  for (const [householdId, name] of [
    [riveraId, "Rivera reward"],
    [cabinId, "Cabin reward"],
  ]) {
    const response = await page.request.post(
      `/api/v1/households/${householdId}/catalog`,
      { data: { commandId: crypto.randomUUID(), name, price: 5 } },
    );
    expect(response.ok()).toBe(true);
  }
  const switcher = page.getByRole("navigation", {
    name: "Household",
    exact: true,
  });
  for (const [destination, path, original, selected] of [
    ["Catalog", "catalog", "Rivera reward Catalog Reward", "Cabin reward Catalog Reward"],
    ["Child Profiles", "child-profiles", "Mia Child Profile", "Leo Child Profile"],
  ] as const) {
    await openManagementPage(page, destination);
    await expect(page.getByRole("article", { name: original, exact: true }))
      .toBeVisible();
    await switcher.getByRole("link", { name: "Cabin Household", exact: true }).click();
    await expect(page).toHaveURL(`/home/${path}?household=${cabinId}`);
    await expect(page.getByRole("article", { name: selected, exact: true }))
      .toBeVisible();
    await expect(page.getByRole("article", { name: original, exact: true }))
      .toHaveCount(0);
    await expect(switcher.getByRole("link", { name: "Cabin Household", exact: true }))
      .toHaveAttribute("aria-current", "page");
    await page.getByRole("link", { name: "Back to Manage", exact: true }).click();
    await expect(page).toHaveURL(`/home?household=${cabinId}&tab=manage`);
    await expect(page.getByRole("heading", { name: "Cabin Household", exact: true }))
      .toBeVisible();
    await switcher.getByRole("link", { name: "Rivera Household", exact: true }).click();
    await expect(page).toHaveURL(`/home?household=${riveraId}&tab=manage`);
  }
});
