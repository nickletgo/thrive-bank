import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

import { openReviewHousehold } from "../support/review-browser";

test("Guardian can find accessible installation guidance and installable app assets", async ({
  page,
}, testInfo) => {
  await page.goto("/");
  const manifestLink = page.locator('link[rel="manifest"]');
  await expect(manifestLink).toHaveAttribute("href", "/manifest.webmanifest");
  const manifestResponse = await page.request.get("/manifest.webmanifest");
  expect(manifestResponse.ok()).toBe(true);
  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({
    name: "Thrive Bank",
    id: "/home",
    start_url: "/home",
    scope: "/",
    display: "standalone",
    icons: expect.arrayContaining([
      expect.objectContaining({ src: "/icon-192.png", sizes: "192x192", type: "image/png" }),
      expect.objectContaining({ src: "/icon-512.png", sizes: "512x512", type: "image/png" }),
    ]),
  });
  for (const size of [192, 512]) {
    const icon = await page.request.get(`/icon-${size}.png`);
    expect(icon.ok()).toBe(true);
    expect(icon.headers()["content-type"]).toContain("image/png");
    const bytes = await icon.body();
    expect(bytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
    expect(bytes.readUInt32BE(16)).toBe(size);
    expect(bytes.readUInt32BE(20)).toBe(size);
  }
  const install = page.getByRole("button", { name: "Install app", exact: true });
  await install.click();
  const guidance = page.getByRole("dialog", { name: "Install Thrive Bank" });
  await expect(guidance).toBeVisible();
  await expect(guidance.getByText(/Safari.*Share.*Add to Home Screen/)).toBeVisible();
  await expect(guidance.getByText(/Chrome.*Install app.*Add to Home screen/)).toBeVisible();
  await expect(guidance.getByText(/Tentative Actions.*Available Stars/)).toBeVisible();
  await expect(guidance.getByRole("button", { name: "Done" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(guidance.getByRole("button", { name: "Done" })).toBeFocused();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  expect(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const doneBox = await guidance.getByRole("button", { name: "Done" }).boundingBox();
  expect(doneBox?.width).toBeGreaterThanOrEqual(44);
  expect(doneBox?.height).toBeGreaterThanOrEqual(44);
  await page.screenshot({ path: testInfo.outputPath("install-guidance.png"), fullPage: true });
  await page.keyboard.press("Escape");
  await expect(guidance).not.toBeVisible();
  await expect(install).toBeFocused();
});

test("a normal Star Award uses one selected-child sheet and four deliberate interactions", async ({
  page,
}, testInfo) => {
  await openReviewHousehold(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const home = page.url();
  const mia = page.getByRole("article", { name: "Mia Child Profile" });
  await expect(page.getByRole("article", { name: /Child Profile$/ })).toHaveCount(3);
  const sheet = page.getByRole("dialog", { name: "Award stars to Mia" });
  const amount = sheet.getByLabel("Star amount");
  const note = sheet.getByLabel("Short note");
  const save = sheet.getByRole("button", { name: "Award 7 Stars", exact: true });

  await test.step("1. Choose Award stars on Mia's loaded card", async () => {
    await mia.getByRole("link", { name: "Award stars" }).click();
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel("Star amount")).toBeVisible();
    await expect(sheet.getByLabel("Short note")).toBeVisible();
  });
  await test.step("2. Enter a normal Star amount", async () => {
    await amount.fill("7");
    await expect(amount).toHaveValue("7");
  });
  await test.step("3. Enter the required short note", async () => {
    await note.fill("Helped with dinner");
    await expect(note).toHaveValue("Helped with dinner");
    // Let React commit the form state before accessibility instrumentation.
    await expect(save).toBeEnabled();
  });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await expect(amount).toHaveValue("7");
  await expect(note).toHaveValue("Helped with dinner");
  const undersized = await sheet.locator("input, button").evaluateAll((controls) =>
    controls.filter((control) => {
      const box = control.getBoundingClientRect();
      return box.width < 44 || box.height < 44;
    }).map((control) => control.getAttribute("aria-label") ?? control.textContent));
  expect(undersized).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath("normal-award.png"), fullPage: true });
  await test.step("4. Save without another review screen", async () => {
    await save.click();
    await expect(sheet).toHaveCount(0);
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
    await expect(mia.locator(".available-stars")).toContainText("7 Stars");
    await expect(page.getByText("7 Stars awarded to Mia.", { exact: true })).toBeVisible();
  });
  await expect(page).toHaveURL(home);
  for (const name of ["Leo", "Noah"]) {
    await expect(page.getByRole("article", { name: `${name} Child Profile` })
      .locator(".available-stars")).toContainText("0 Stars");
  }
  expect(await page.evaluate(() =>
    document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Completion time is a human review measure; this check verifies steps, not human speed.
});
