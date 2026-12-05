import AxeBuilder from "@axe-core/playwright";
import { expect, test } from "@playwright/test";

test("Guardian requests a code, enters the protected shell, and signs out", async ({
  page,
}, testInfo) => {
  const email = `guardian-${testInfo.project.name}@example.com`;
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");

  await expect(
    page.getByRole("heading", { name: "Your family promises, kept visible." }),
  ).toBeVisible();
  await page.getByLabel("Guardian email").fill(email);
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();

  await expect(page.getByText(`Enter the code sent to ${email}`)).toBeVisible();
  await expect(page.getByLabel("Six-digit code")).toHaveValue(/^\d{6}$/);
  await expect(page.locator(".auth-form").getByRole("status")).toHaveText(
    "Your local test code is filled in. No email was sent.",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.getByLabel("Six-digit code").focus();
  await expect(page.getByLabel("Six-digit code")).toBeFocused();
  expect(
    await page.locator("form button, form input").evaluateAll((controls) =>
      controls.flatMap((control) => {
        const box = control.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44 ? [] : [control.tagName];
      }),
    ),
  ).toEqual([]);
  await page.screenshot({
    fullPage: true,
    path: testInfo.outputPath("local-sign-in-autofill.png"),
  });
  await page.getByRole("button", { name: "Enter Thrive Bank" }).click();

  await expect(
    page.getByRole("heading", { name: "Guardian Home" }),
  ).toBeVisible();
  await expect(
    page.getByText("Stars are symbolic family value, not real money."),
  ).toBeVisible();
  // The streamed heading can exist before the new document's stylesheet loads.
  await page.waitForLoadState("load");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  const undersizedControls = await page
    .locator("main button, main input")
    .evaluateAll((controls) =>
      controls.flatMap((control) => {
        const box = control.getBoundingClientRect();
        return box.width >= 44 && box.height >= 44
          ? []
          : [
              `${control.tagName}:${control.textContent}:${box.width}x${box.height}`,
            ];
      }),
    );
  expect(undersizedControls).toEqual([]);

  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(
    page.getByRole("button", { name: "Email me a sign-in code" }),
  ).toBeVisible();
  await page.goto("/home");
  await expect(page).toHaveURL(/\/$/);
});

test.describe("local autofill recovery", () => {
  test.use({ serviceWorkers: "block" });

  test("Guardian can enter a code manually when local autofill cannot connect", async ({
    page,
  }, testInfo) => {
    const email = `autofill-unavailable-${testInfo.project.name}@example.com`;
    await page.goto("/");
    await page.route("**/api/test/email-code?*", (route) =>
      route.abort("failed"),
    );
    await page.getByLabel("Guardian email").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in code" }).click();
    await expect(page.getByLabel("Six-digit code")).toHaveValue("");
    await expect(page.locator("form").getByRole("alert")).toHaveText(
      "Could not fill the local test code. Enter it manually or use a different email to try again.",
    );
    await expect(
      page.getByRole("button", { name: "Enter Thrive Bank" }),
    ).toBeEnabled();
    await page.getByLabel("Six-digit code").fill(await readLatestCode(email));
    await page.getByRole("button", { name: "Enter Thrive Bank" }).click();
    await expect(
      page.getByRole("heading", { name: "Guardian Home" }),
    ).toBeVisible();
  });

  test("Guardian gets a fresh autofilled code after changing email", async ({
    page,
  }, testInfo) => {
    await page.goto("/");
    await page
      .getByLabel("Guardian email")
      .fill(`autofill-first-${testInfo.project.name}@example.com`);
    await page.getByRole("button", { name: "Email me a sign-in code" }).click();
    await expect(page.getByLabel("Six-digit code")).toHaveValue(/^\d{6}$/);
    await page.getByRole("button", { name: "Use a different email" }).click();
    const email = `Autofill-Second-${testInfo.project.name}@example.com`;
    await page.getByLabel("Guardian email").fill(email);
    await page.getByRole("button", { name: "Email me a sign-in code" }).click();
    await expect(page.getByLabel("Six-digit code")).toHaveValue(/^\d{6}$/);
    await expect(page.getByLabel("Six-digit code")).toHaveValue(
      await readLatestCode(email),
    );
    await page.getByRole("button", { name: "Enter Thrive Bank" }).click();
    await expect(
      page.getByRole("heading", { name: "Guardian Home" }),
    ).toBeVisible();
  });
});

async function readLatestCode(email: string) {
  const response = await fetch(
    `${process.env.PLAYWRIGHT_TEST_BASE_URL}/api/test/email-code?email=${encodeURIComponent(email.toLowerCase())}`,
  );
  expect(response.ok).toBeTruthy();
  const result = (await response.json()) as { code: string };
  return result.code;
}
