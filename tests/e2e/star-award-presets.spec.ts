import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

import { openManagementPage } from "../support/management-browser";
import { offlineTest } from "../support/offline-browser";
import { openReviewHousehold } from "../support/review-browser";

const note = "Finish an online lesson";
const screenshotStyle = "nextjs-portal { display: none; }";

function todayBankDay() {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
  }).format(new Date()).toUpperCase();
}

test("Guardian creates and reuses a child's preset, then edits it at Bank Day", async ({ page }, testInfo) => {
  test.setTimeout(60_000);
  await openReviewHousehold(page, ["Leo", "Mia"], todayBankDay());
  const primary = page.getByRole("navigation", { name: "Primary navigation" });
  const leo = page.getByRole("article", { name: "Leo Child Profile", exact: true });
  const award = page.getByRole("dialog", { name: "Award stars to Leo" });
  await leo.getByRole("link", { name: "Award stars" }).click();
  await expect(award.getByLabel("Star amount")).toBeFocused();
  const add = award.getByRole("button", { name: "Add Star Award preset", exact: true });
  await add.click();
  const creation = award.getByRole("form", { name: "Add Star Award preset" });
  await expect(creation.getByLabel("Star amount")).toBeFocused();
  await creation.getByLabel("Star amount").fill("3");
  await creation.getByLabel("Short note").fill(note);
  const save = creation.getByRole("button", { name: "Save preset", exact: true });
  await save.evaluate((button) => button.scrollIntoView({ block: "center" }));
  await page.screenshot({ path: testInfo.outputPath("create-preset.png"), style: screenshotStyle });
  await creation.getByLabel("Short note").press("Enter");
  await expect(award.getByRole("status").getByText("Preset saved.")).toBeVisible();
  await expect(add).toBeFocused();
  await expect(award.getByLabel("Star amount")).toHaveValue("");
  await expect(award.getByLabel("Short note")).toHaveValue("");

  const preset = (amount: number) =>
    award.getByRole("button", { name: `${note} · ${amount} Stars`, exact: true });
  await preset(3).click();
  await expect(award.getByLabel("Star amount")).toHaveValue("3");
  await expect(award.getByLabel("Short note")).toHaveValue(note);
  const presetBox = await preset(3).boundingBox();
  const amountBox = await award.getByLabel("Star amount").boundingBox();
  expect(presetBox?.height).toBeGreaterThanOrEqual(44);
  expect(presetBox?.y).toBeLessThan(amountBox?.y ?? 0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()?.width ?? 0);
  expect(await new AxeBuilder({ page }).include(".award-sheet").analyze().then(({ violations }) => violations)).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("award-preset.png"), style: screenshotStyle });
  await award.getByRole("button", { name: "Award 3 Stars", exact: true }).click();
  await expect(award).toHaveCount(0);

  await openManagementPage(page, "Manage");
  await page.getByRole("button", { name: "Review Leo", exact: true }).click();
  const review = page.getByRole("dialog", { name: "Bank Day for Leo" });
  const presets = review.getByRole("region", { name: "Star Award presets" });
  await expect(review.getByRole("button", { name: "Add Star Award preset" })).toHaveCount(0);
  await presets.getByRole("button", { name: `Edit ${note}`, exact: true }).click();
  await presets.getByLabel("Star amount").fill("4");
  await presets.getByRole("button", { name: "Save preset", exact: true }).click();
  await expect(presets.getByText("4 Stars", { exact: true })).toBeVisible();
  await presets.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("bank-day-preset.png"), style: screenshotStyle });
  await review.getByRole("button", { name: "Close", exact: true }).click();

  await primary.getByRole("link", { name: "Home", exact: true }).click();
  await leo.getByRole("link", { name: "Award stars" }).click();
  await preset(4).click();
  await expect(award.getByLabel("Star amount")).toHaveValue("4");
  await expect(award.getByLabel("Short note")).toHaveValue(note);
  await award.getByRole("button", { name: "Award 4 Stars", exact: true }).click();
  await expect(award).toHaveCount(0);

  await openManagementPage(page, "Manage");
  await page.getByRole("button", { name: "Review Leo", exact: true }).click();
  await presets.getByRole("button", { name: `Edit ${note}`, exact: true }).click();
  await presets.getByLabel("Star amount").fill("25");
  await presets.getByRole("button", { name: "Save preset", exact: true }).click();
  await expect(presets.getByText("25 Stars", { exact: true })).toBeVisible();
  const keep = review.getByRole("button", { name: "Keep Stars", exact: true });
  await expect(keep).toBeDisabled();
  for (const label of [
    "We reviewed Stars earned.",
    "We reviewed pending Redemptions.",
    "We reviewed Available and Reserved Stars.",
    "We reviewed upcoming Catalog changes.",
  ]) {
    await review.getByLabel(label).check();
  }
  await expect(keep).toBeEnabled();
  await keep.click();
  await expect(review).toHaveCount(0);

  await primary.getByRole("link", { name: "Home", exact: true }).click();
  await leo.getByRole("link", { name: "Award stars" }).click();
  await preset(25).click();
  await expect(award.getByLabel("Star amount")).toHaveValue("25");
  await award.getByRole("button", { name: "Review 25-star award", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", { name: "Review 25-star award for Leo" });
  await expect(confirmation.getByText(note, { exact: true })).toBeVisible();
  await expect(confirmation.getByRole("button", { name: "Confirm 25-star award" })).toBeEnabled();
  await confirmation.getByRole("button", { name: "Go back" }).click();
  await award.getByRole("button", { name: "Close Star Award" }).click();

  const mia = page.getByRole("article", { name: "Mia Child Profile", exact: true });
  await mia.getByRole("link", { name: "Award stars" }).click();
  const miaAward = page.getByRole("dialog", { name: "Award stars to Mia" });
  await expect(miaAward.getByRole("button", { name: "Add Star Award preset", exact: true })).toBeVisible();
  await expect(miaAward.getByLabel("Star amount")).toBeVisible();
  await expect(miaAward.getByLabel("Star amount")).toHaveValue("");
  await expect(miaAward.getByRole("button", { name: /Finish an online lesson/ })).toHaveCount(0);
  await miaAward.getByRole("button", { name: "Close Star Award", exact: true }).click();

  await primary.getByRole("link", { name: "History", exact: true }).click();
  await page.getByRole("tab", { name: "Leo", exact: true }).click();
  const entries = page.getByRole("article").filter({ hasText: note });
  await expect(entries).toHaveCount(2);
  await expect(entries.filter({ hasText: "+3" })).toHaveCount(1);
  await expect(entries.filter({ hasText: "+4" })).toHaveCount(1);
});

for (const edit of ["manual fields", "recent note"] as const) {
  offlineTest(`a slow preset selection preserves newer ${edit}`, async ({ page, originConnection }) => {
    const householdId = await openReviewHousehold(page, ["Leo"]);
    const child = page.getByRole("article", { name: "Leo Child Profile" });
    const profiles = `/api/v1/households/${householdId}/child-profiles`;
    const { data: { childProfiles: [leo] } } = await (await page.request.get(profiles)).json();
    const presets = `${profiles}/${leo.id}/star-award-presets`;
    const { data: { preset } } = await (await page.request.post(presets, { data: { amount: 3, note } })).json();
    const recent = "Helped with recycling";
    const awardResponse = await page.request.post(`/api/v1/households/${householdId}/star-awards`, {
      data: { commandId: randomUUID(), childProfileId: leo.id, amount: 1, note: recent },
    });
    expect(awardResponse.status()).toBe(201);
    await child.getByRole("link", { name: "Award stars" }).click();
    const award = page.getByRole("dialog", { name: "Award stars to Leo" });
    const picker = award.getByRole("button", { name: `${note} · 3 Stars`, exact: true });
    await expect(picker).toBeVisible();
    const amount = award.getByLabel("Star amount");
    const shortNote = award.getByLabel("Short note");
    await amount.fill("6");
    await shortNote.fill("Initial draft");

    expect((await page.request.patch(`${presets}/${preset.id}`, { data: { amount: 4, note } })).ok()).toBe(true);
    const held = originConnection.holdNextResponse("/star-award-presets");
    await picker.click();
    await held.started;
    try {
      if (edit === "manual fields") {
        await amount.fill("7");
        await shortNote.fill("Newer manual draft");
      } else {
        await award.getByRole("button", { name: recent, exact: true }).click();
      }
    } finally {
      held.release();
    }

    await expect(award.getByRole("button", { name: `${note} · 4 Stars`, exact: true })).toBeVisible();
    await expect(amount).toHaveValue(edit === "manual fields" ? "7" : "6", { timeout: 2_000 });
    await expect(shortNote).toHaveValue(edit === "manual fields" ? "Newer manual draft" : recent);
    await expect(award.getByText(/^Filled /)).toHaveCount(0);
  });
}

offlineTest("retrying a preset after losing its save response persists only one preset", async ({ page, originConnection }) => {
  await openReviewHousehold(page, ["Leo"]);
  const openAward = page.getByRole("article", { name: "Leo Child Profile" }).getByRole("link", { name: "Award stars" });
  const award = page.getByRole("dialog", { name: "Award stars to Leo" });
  await openAward.click();
  await award.getByRole("button", { name: "Add Star Award preset", exact: true }).click();
  const creation = award.getByRole("form", { name: "Add Star Award preset" });
  await creation.getByLabel("Star amount").fill("3");
  await creation.getByLabel("Short note").fill(note);
  const save = creation.getByRole("button", { name: "Save preset" });

  const lost = originConnection.loseNextResponse("/star-award-presets");
  await save.click();
  await lost;
  await expect(creation.getByRole("alert")).toHaveText("Could not save the preset. Try again when online.");
  originConnection.setOffline(false);
  await save.click();
  await expect(award.getByText("Preset saved.", { exact: true })).toBeVisible();
  await page.reload();
  await openAward.click();
  await expect(award.getByRole("button", { name: "Add Star Award preset", exact: true })).toBeVisible();
  await expect(award.getByRole("button", { name: `${note} · 3 Stars`, exact: true })).toHaveCount(1, { timeout: 2_000 });
  await expect(award.getByLabel("Star amount")).toHaveValue("");
  await expect(award.getByLabel("Short note")).toHaveValue("");
});

offlineTest("an unreachable origin blocks preset selection and saving, but not manual awards", async ({
  page, originConnection,
}) => {
  await openReviewHousehold(page, ["Leo"], todayBankDay());
  const leo = page.getByRole("article", { name: "Leo Child Profile" });
  await leo.getByRole("link", { name: "Award stars" }).click();
  const award = page.getByRole("dialog", { name: "Award stars to Leo" });
  const add = award.getByRole("button", { name: "Add Star Award preset" });
  const creation = award.getByRole("form", { name: "Add Star Award preset" });
  const save = creation.getByRole("button", { name: "Save preset" });
  await add.click();
  await creation.getByLabel("Star amount").fill("3");
  await creation.getByLabel("Short note").fill(note);
  await save.click();
  await expect(award.getByText("Preset saved.", { exact: true })).toBeVisible();

  await add.click();
  await creation.getByLabel("Star amount").fill("4");
  await creation.getByLabel("Short note").fill("Draft preset");
  originConnection.setOffline(true);
  await save.click();
  await expect(creation.getByRole("alert")).toHaveText("Could not save the preset. Try again when online.");
  await expect(creation.getByLabel("Star amount")).toHaveValue("4");
  await expect(creation.getByLabel("Short note")).toHaveValue("Draft preset");
  await creation.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(add).toBeFocused();

  const preset = award.getByRole("button", { name: `${note} · 3 Stars` });
  await expect(preset).toBeVisible();
  await expect(award.getByRole("button", { name: /Draft preset/ })).toHaveCount(0);
  await preset.click();
  await expect(award.getByRole("alert")).toHaveText("Preset unavailable. You can still enter the award manually.");
  await expect(award.getByLabel("Star amount")).toHaveValue("");
  await expect(award.getByLabel("Short note")).toHaveValue("");
  await award.getByLabel("Star amount").fill("2");
  await award.getByLabel("Short note").fill("Manual offline award");
  await award.getByRole("button", { name: "Award 2 Stars", exact: true }).click();
  await expect(award).toHaveCount(0);
  await expect(leo.getByText("Manual offline award — Tentative")).toBeVisible();
  await expect(leo.getByText("Tentative Stars: 2", { exact: true })).toBeVisible();
  originConnection.setOffline(false);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(leo.getByText("Manual offline award — Tentative")).toHaveCount(0);
  await expect(leo.locator(".available-stars strong")).toHaveText("2 Stars");
});
