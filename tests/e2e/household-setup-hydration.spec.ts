import { expect, test } from "@playwright/test";

import { openReviewHousehold } from "../support/review-browser";

test.use({ serviceWorkers: "block", timezoneId: "UTC" });

test("Household setup waits for its browser time zone before accepting edits", async ({ page, context }) => {
  await openReviewHousehold(page, []);
  const setup = await context.newPage();
  let release!: () => void;
  const scripts = new Promise<void>((resolve) => { release = resolve; });
  await setup.route((url) => url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".js"),
    async (route) => {
      await scripts;
      await route.continue();
    });
  try {
    await setup.goto("/home?setup=new", { waitUntil: "commit" });
    const timeZone = setup.getByLabel("Time zone");
    await expect(timeZone).toBeVisible();
    await expect(timeZone).toBeDisabled();
    await expect(setup.getByLabel("Household name")).toBeDisabled();
    release();
    await expect(timeZone).toBeEnabled();
    await expect(timeZone).toHaveValue("UTC");
    await timeZone.fill("Pacific/Auckland");
    await setup.getByLabel("Household name").fill("Hydration Household");
    await setup.getByRole("button", { name: "Create Hydration Household", exact: true }).click();
    await expect(setup.getByRole("heading", { name: "Set up your Household", exact: true })).toHaveCount(0);
    await setup.getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: "Manage", exact: true }).click();
    await expect(setup.getByRole("heading", { name: "Hydration Household", exact: true })).toBeVisible();
    await expect(setup.getByText("Pacific/Auckland", { exact: true })).toBeVisible();
    await setup.reload();
    await expect(setup.getByText("Pacific/Auckland", { exact: true })).toBeVisible();
  } finally {
    release();
    await setup.unrouteAll({ behavior: "wait" });
    await setup.close();
  }
});
