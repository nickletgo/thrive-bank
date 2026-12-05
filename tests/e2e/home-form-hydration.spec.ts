import { expect, test, type Page } from "@playwright/test";

import { openReviewHousehold } from "../support/review-browser";

test.use({ serviceWorkers: "block" });

test("Home waits for handlers before enabling child actions", async ({ page, context }) => {
  const householdId = await openReviewHousehold(page, ["Mia"]);
  const home = await context.newPage();
  let release!: () => void;
  const scripts = new Promise<void>((resolve) => { release = resolve; });
  await home.route((url) => url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".js"),
    async (route) => { await scripts; await route.continue(); });
  try {
    await home.goto(`/home?household=${householdId}`, { waitUntil: "commit" });
    const mia = home.getByRole("article", { name: "Mia Child Profile" });
    const award = mia.getByRole("link", { name: "Award stars" });
    const redeem = mia.getByRole("link", { name: "Redeem" });
    await expect(award).toBeVisible();
    await expect(redeem).toBeVisible();
    await expect(award).toBeDisabled({ timeout: 1_000 });
    await expect(redeem).toBeDisabled();
    await expect(award).not.toHaveAttribute("href");
    await expect(redeem).not.toHaveAttribute("href");

    release();
    await award.click();
    const awardSheet = home.getByRole("dialog", { name: "Award stars to Mia" });
    await expect(awardSheet.getByLabel("Star amount")).toBeVisible();
    await awardSheet.getByRole("button", { name: "Close Star Award" }).click();
    await expect(award).toBeFocused();
    await redeem.press("Enter");
    await expect(home.getByRole("dialog", { name: "Redeem for Mia" })).toBeVisible();
  } finally {
    release();
    await home.close();
  }
});

test("History waits for handlers before accepting a Child Profile switch", async ({ page, context }) => {
  await openReviewHousehold(page, ["Mia", "Noah"]);
  const historyUrl = await page.getByRole("navigation", { name: "Primary navigation" })
    .getByRole("link", { name: "History" }).getAttribute("href");
  expect(historyUrl).toBeTruthy();
  const history = await context.newPage();
  let release!: () => void;
  const scripts = new Promise<void>((resolve) => { release = resolve; });
  await history.route((url) => url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".js"),
    async (route) => { await scripts; await route.continue(); });
  try {
    await history.goto(historyUrl!, { waitUntil: "commit" });
    const noah = history.getByRole("tab", { name: "Noah" });
    await expect(noah).toBeVisible();
    await expect(noah).toBeDisabled();
    release();
    await noah.click();
    await expect(noah).toHaveAttribute("aria-selected", "true");
    await expect(history.locator(".history-child-summary")).toContainText("Noah");
  } finally {
    release();
    await history.close();
  }
});

test("Child Profiles waits for handlers before accepting edits", async ({ page, context }) => {
  const householdId = await openReviewHousehold(page, []);
  const home = await context.newPage();
  await recordHydrationInputEvents(home);
  let release!: () => void;
  const scripts = new Promise<void>((resolve) => { release = resolve; });
  await home.route((url) => url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".js"),
    async (route) => { await scripts; await route.continue(); });
  try {
    await home.goto(`/home/child-profiles?household=${householdId}`, { waitUntil: "commit" });
    await expect(home.getByLabel("Child display name")).toBeVisible();
    await expect(home.getByLabel("Child display name")).toBeDisabled();
    await expect(home.getByRole("region", { name: "Manage Child Profiles" })).toBeVisible();
    await expect(home.getByRole("button", { name: "Create Child Profile", exact: true })).toBeDisabled();
    await expect(home.getByRole("button", { name: "Sign out", exact: true })).toBeDisabled();
    release();
    await logHydrationInputs(home, "before child name");
    await home.getByLabel("Child display name").fill("Mia");
    await logHydrationInputs(home, "after child name");
    await expect(home.getByLabel("Child display name")).toHaveValue("Mia");
    await home.getByRole("button", { name: "Create Mia Child Profile" }).click();
    await expect(home.getByRole("article", { name: "Mia Child Profile" })).toBeVisible();
  } finally {
    release();
    await home.close();
  }
});

test("Catalog waits for handlers before accepting edits", async ({ page, context }) => {
  const householdId = await openReviewHousehold(page, []);
  const home = await context.newPage();
  await recordHydrationInputEvents(home);
  let release!: () => void;
  const scripts = new Promise<void>((resolve) => { release = resolve; });
  await home.route((url) => url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".js"),
    async (route) => { await scripts; await route.continue(); });
  try {
    await home.goto(`/home/catalog?household=${householdId}`, { waitUntil: "commit" });
    await expect(home.getByLabel("Catalog Reward name")).toBeVisible();
    await expect(home.getByLabel("Catalog Reward name")).toBeDisabled();
    await expect(home.getByLabel("Catalog Reward price")).toBeDisabled();
    await expect(home.getByRole("button", { name: "Sign out", exact: true })).toBeDisabled();
    release();
    await home.getByLabel("Catalog Reward name").fill("Bike ride");
    await home.getByLabel("Catalog Reward price").fill("5");
    await logHydrationInputs(home, "after Catalog fields");
    await expect(home.getByLabel("Catalog Reward name")).toHaveValue("Bike ride");
    await expect(home.getByLabel("Catalog Reward price")).toHaveValue("5");
    await home.getByRole("button", { name: "Create Bike ride Catalog Reward" }).click();
    await expect(home.getByRole("article", { name: "Bike ride Catalog Reward" })
      .getByText("Active", { exact: true })).toBeVisible();
  } finally {
    release();
    await home.close();
  }
});

async function recordHydrationInputEvents(page: Page) {
  await page.addInitScript(() => {
    const state = window as typeof window & {
      __thriveHydrationInputs: Record<string, unknown>[];
    };
    state.__thriveHydrationInputs = [];
    for (const type of ["focus", "blur", "beforeinput", "input", "change"]) {
      document.addEventListener(type, (event) => {
        const input = event.target;
        if (!(input instanceof HTMLInputElement) ||
            !/^(child-display-name|catalog-reward)-/.test(input.id)) return;
        const record = (phase: string) => {
          state.__thriveHydrationInputs.push({
            phase,
            type: event.type,
            time: Math.round(performance.now()),
            id: input.id,
            value: input.value,
            disabled: input.disabled,
            trusted: event.isTrusted,
            focused: document.hasFocus(),
            readyState: document.readyState,
            inputType: event instanceof InputEvent ? event.inputType : null,
            data: event instanceof InputEvent ? event.data : null,
          });
        };
        record("capture");
        queueMicrotask(() => record("after dispatch"));
      }, true);
    }
  });
}

async function logHydrationInputs(page: Page, phase: string) {
  const state = await page.evaluate(() => ({
    readyState: document.readyState,
    focused: document.hasFocus(),
    activeElementId: document.activeElement?.id,
    fields: [...document.querySelectorAll<HTMLInputElement>(
      ".child-profile-form input, .catalog-form input",
    )].map((input) => ({
      id: input.id,
      value: input.value,
      disabled: input.disabled,
    })),
    createLabel: document.querySelector(".child-profile-form button")?.textContent,
    events: (window as typeof window & {
      __thriveHydrationInputs?: Record<string, unknown>[];
    }).__thriveHydrationInputs ?? [],
  }));
  console.info("Home hydration diagnostics:", JSON.stringify({ phase, ...state }));
}
