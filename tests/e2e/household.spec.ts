import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { nextHouseholdBankDay } from "../support/household-time";
import { openManagementPage } from "../support/management-browser";

test("Guardian configures a Household and reopens its exact rules", async ({
  page,
}, testInfo) => {
  const email = `household-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);

  await expect(
    page.getByRole("heading", { name: "Set up your Household" }),
  ).toBeVisible();
  await createHousehold(page, "Rivera Household");

  await expect(
    page.getByRole("heading", { name: "Rivera Household" }),
  ).toBeVisible();
  await expect(page.getByText("3 Stars = $1.00")).toBeVisible();
  await expect(page.getByText("Saturday Bank Day")).toBeVisible();

  await page.reload();
  await expect(
    page.getByRole("heading", { name: "Rivera Household" }),
  ).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Set up your Household" }),
  ).toHaveCount(0);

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

  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("configured-household.png"),
  });
});

test("Guardian creates and selects more than one isolated Household", async ({
  page,
}, testInfo) => {
  const email = `multi-household-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");

  await page
    .getByRole("link", { name: "Create another Household" })
    .click();
  await createHousehold(page, "Cabin Household");

  await expect(
    page.getByRole("heading", { name: "Cabin Household" }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Household" }),
  ).toContainText("Rivera Household");
  await page.getByRole("link", { name: "Rivera Household" }).click();
  await expect(
    page.getByRole("heading", { name: "Rivera Household" }),
  ).toBeVisible();
});

test("Guardian creates three Child Profiles and uses their selected card actions", async ({
  page,
}, testInfo) => {
  const email = `child-profiles-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household", nextHouseholdBankDay());

  await openManagementPage(page, "Child Profiles");
  for (const name of ["Mia", "Leo", "Noah"]) {
    await page.getByLabel("Child display name").fill(name);
    await page
      .getByRole("button", { name: `Create ${name} Child Profile` })
      .click();
    const card = page.getByRole("article", { name: `${name} Child Profile` });
    await expect(card).toBeVisible();
    await expect(card.getByText("Tentative Child Profile")).toHaveCount(0);
  }

  const cards = page.getByRole("article");
  await expect(cards).toHaveCount(3);
  for (const name of ["Mia", "Leo", "Noah"]) {
    const card = page.getByRole("article", {
      name: `${name} Child Profile`,
    });
    await expect(card.getByText("0 Stars", { exact: true })).toHaveCount(0);
    await expect(card.getByRole("button", { name: `Archive ${name}` })).toBeEnabled();
    await expect(card.getByText("Reserved Stars")).toHaveCount(0);
  }

  await openManagementPage(page, "Manage");
  await expect(
    page.getByRole("heading", { name: "Needs your attention" }),
  ).toBeVisible();
  await expect(
    page.getByText("No overdue Bank Days or pending Redemptions."),
  ).toBeVisible();

  await page.getByRole("link", { name: "Home", exact: true }).click();
  await page
    .getByRole("article", { name: "Mia Child Profile" })
    .getByRole("link", { name: "Award stars" })
    .click();
  await expect(
    page.getByRole("status").getByText("Award stars for Mia"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Close Star Award" }).click();

  await page
    .getByRole("article", { name: "Leo Child Profile" })
    .getByRole("link", { name: "Redeem" })
    .click();
  await expect(
    page.getByRole("status").getByText("Redeem for Leo"),
  ).toBeVisible();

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
  await expect(
    page.getByText(/ranking|savings goal|lesson|streak/i),
  ).toHaveCount(0);
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("guardian-home-child-profiles.png"),
  });
});

test("Guardian records normal and reviewed Star Awards and reuses a recent note", async ({
  page,
}, testInfo) => {
  const email = `star-award-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await card.getByRole("link", { name: "Award stars" }).click();
  const sheet = page.getByRole("dialog", { name: "Award stars to Mia" });
  await expect(sheet).toBeVisible();
  await sheet.getByLabel("Star amount").fill("7");
  await sheet.getByLabel("Short note").fill("Helped with dinner");
  await sheet.getByRole("button", { name: "Award 7 Stars" }).click();
  await expect(page.getByText("7 Stars awarded to Mia.")).toBeVisible();

  await card.getByRole("link", { name: "Award stars" }).click();
  await sheet.getByRole("button", { name: "Helped with dinner" }).click();
  await expect(sheet.getByLabel("Short note")).toHaveValue(
    "Helped with dinner",
  );
  await sheet.getByLabel("Star amount").fill("25");
  await sheet.getByRole("button", { name: "Review 25-star award" }).click();

  const review = page.getByRole("alertdialog", {
    name: "Review 25-star award for Mia",
  });
  await expect(
    page.getByRole("dialog", { name: "Award stars to Mia" }),
  ).toHaveCount(0);
  await expect(review.getByText("Helped with dinner")).toBeVisible();
  await expect(
    review.getByRole("button", { name: "Confirm 25-star award" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(review.getByRole("button", { name: "Go back" })).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await review
    .getByRole("button", { name: "Confirm 25-star award" })
    .click();
  await expect(card.getByText("32 Stars")).toBeVisible();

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
    path: testInfo.outputPath("star-award.png"),
  });
});

test("Guardian sees offline awards as Tentative until synchronization accepts or rejects them", async ({
  context,
  page,
}, testInfo) => {
  const email = `offline-award-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);
  await createHousehold(page, "Rivera Household");
  await createChildProfile(page, "Mia");

  const card = page.getByRole("article", { name: "Mia Child Profile" });
  await expect(card.getByText("Tentative Child Profile")).toHaveCount(0);
  await page.getByRole("link", { name: "Home", exact: true }).press("Enter");
  await expect(card.getByText("Available Stars", { exact: true })).toBeVisible();
  await context.setOffline(true);
  await card.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill("5");
  await page.getByLabel("Short note").fill("Offline help");
  await page.getByRole("button", { name: "Award 5 Stars" }).click();
  await expect(card.locator(".available-stars")).toContainText(
    "Available Stars0 Stars",
  );
  await expect(card.getByText("Tentative Stars: 5")).toBeVisible();
  await expect(page.getByText("Offline help — Tentative")).toBeVisible();

  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(card.getByText("5 Stars")).toBeVisible();
  await expect(card.getByText("Tentative Stars: 5")).toHaveCount(0);
  if (testInfo.project.name !== "mobile-chrome") {
    return;
  }

  await page.route("**/commands", async (route) => {
    await route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Try again.",
        },
      }),
    });
  });
  await context.setOffline(true);
  await card.getByRole("link", { name: "Award stars" }).click();
  await page.getByLabel("Star amount").fill("2");
  await page.getByLabel("Short note").fill("Rejected offline award");
  await page.getByRole("button", { name: "Award 2 Stars" }).click();
  const unavailable = page.waitForResponse(
    (response) =>
      response.url().endsWith("/commands") && response.status() === 503,
  );
  await context.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await unavailable;
  await expect(
    page.getByText("Rejected offline award — Tentative"),
  ).toBeVisible();

  await page.unroute("**/commands");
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
              code: "STAR_AWARD_REJECTED",
              message: "This Tentative Action is no longer valid.",
            },
          })),
          cursor: "djI6MDow",
        },
      }),
    });
  });
  await expect(
    async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("online")));
      await expect(
        page.getByText(
          "Rejected offline award — Rejected: This Tentative Action is no longer valid.",
        ),
      ).toBeVisible({ timeout: 1_000 });
    },
  ).toPass();
  await expect(card.getByText("5 Stars")).toBeVisible();
});

test("Household Owner creates Catalog Rewards and understands current, upcoming, and suspended states", async ({
  page,
}, testInfo) => {
  const email = `catalog-${testInfo.project.name}-${Date.now()}@example.com`;
  await signIn(page, email);

  await page.getByLabel("Household name").fill("Rivera Household");
  await page.getByLabel("Time zone").fill("America/Los_Angeles");
  await page.getByLabel("Weekly Bank Day").selectOption("SATURDAY");
  await page.getByLabel("Currency", { exact: true }).fill("USD");
  await page.getByLabel("Stars in the Conversion Rate").fill("3");
  await page.getByLabel("Currency value in the Conversion Rate").fill("1.00");
  await page.getByLabel("Award Warning Threshold").fill("25");
  await page.getByLabel("Optional reward name").fill("Choose dessert");
  await page.getByLabel("Optional reward price").fill("12");
  await page.getByRole("button", { name: "Add setup reward" }).click();
  await page
    .getByRole("button", { name: "Create Rivera Household" })
    .click();
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Manage", exact: true }).click();

  await openManagementPage(page, "Catalog");
  const catalog = page.getByRole("region", { name: "Catalog" });
  const dessert = catalog.getByRole("article", {
    name: "Choose dessert Catalog Reward",
  });
  await expect(dessert.getByText("Current price: 12 Stars")).toBeVisible();

  await catalog.getByLabel("Catalog Reward name").fill("Pick the movie");
  await catalog.getByLabel("Catalog Reward price").fill("15");
  await catalog
    .getByRole("button", { name: "Create Pick the movie Catalog Reward" })
    .click();
  const movie = catalog.getByRole("article", {
    name: "Pick the movie Catalog Reward",
  });
  await expect(movie.getByText("Current price: 15 Stars")).toBeVisible();

  await movie.getByLabel("New price").fill("19");
  await movie.getByRole("button", { name: "Schedule 19-star price" }).click();
  await expect(movie.getByText("Upcoming price: 19 Stars")).toBeVisible();
  await expect(movie.getByText(/takes effect/i)).toBeVisible();

  await dessert.getByRole("button", { name: "Schedule removal" }).click();
  await expect(dessert.getByText("Upcoming removal")).toBeVisible();
  await expect(dessert.getByText("Current price: 12 Stars")).toBeVisible();

  await movie.getByRole("button", { name: "Suspend now" }).click();
  const suspensionReview = page.getByRole("alertdialog", {
    name: "Suspend Pick the movie",
  });
  await expect(
    suspensionReview.getByText(
      "New Redemptions will stop immediately. Existing pending Redemptions remain unchanged.",
    ),
  ).toBeVisible();
  await suspensionReview
    .getByRole("button", { name: "Confirm suspension" })
    .click();
  await expect(movie.getByText("Suspended")).toBeVisible();
  await expect(movie.getByText("Upcoming price: 19 Stars")).toBeVisible();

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
    path: testInfo.outputPath("catalog-lifecycle.png"),
  });
});

async function signIn(
  page: import("@playwright/test").Page,
  email: string,
) {
  await page.goto("/");
  await page.getByLabel("Guardian email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  const code = await expect
    .poll(async () => {
      const response = await fetch(
        `${process.env.PLAYWRIGHT_TEST_BASE_URL}/api/test/email-code?email=${encodeURIComponent(email)}`,
      );
      if (!response.ok) {
        return undefined;
      }
      return ((await response.json()) as { code: string }).code;
    })
    .toMatch(/^\d{6}$/)
    .then(() => readLatestCode(email));
  await page.getByLabel("Six-digit code").fill(code);
  await page.getByRole("button", { name: "Enter Thrive Bank" }).click();
}

async function createHousehold(
  page: import("@playwright/test").Page,
  name: string,
  bankDay = "SATURDAY",
) {
  await page.getByLabel("Household name").fill("");
  await page.getByLabel("Household name").fill(name);
  await page.getByLabel("Time zone").fill("America/Los_Angeles");
  await page.getByLabel("Weekly Bank Day").selectOption(bankDay);
  await page.getByLabel("Currency", { exact: true }).fill("USD");
  await page.getByLabel("Stars in the Conversion Rate").fill("3");
  await page.getByLabel("Currency value in the Conversion Rate").fill("1.00");
  await page.getByLabel("Award Warning Threshold").fill("25");
  await page.getByLabel("Household name").fill("");
  await page.getByLabel("Household name").fill(name);
  await expect(
    page.getByRole("button", { name: `Create ${name}` }),
  ).toBeVisible();
  await page.getByRole("button", { name: `Create ${name}` }).click();
  await expect(page.getByRole("heading", { name: "Set up your Household", exact: true })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "Manage", exact: true }).click();
}

async function createChildProfile(
  page: import("@playwright/test").Page,
  name: string,
) {
  await openManagementPage(page, "Child Profiles");
  await page.getByLabel("Child display name").fill(name);
  await page
    .getByRole("button", { name: `Create ${name} Child Profile` })
    .click();
}

async function readLatestCode(email: string) {
  const response = await fetch(
    `${process.env.PLAYWRIGHT_TEST_BASE_URL}/api/test/email-code?email=${encodeURIComponent(email)}`,
  );
  const { code } = (await response.json()) as { code: string };
  return code;
}
