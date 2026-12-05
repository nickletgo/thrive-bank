import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test("Guardian can recover from connectivity loss while requesting a sign-in code", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Guardian email").fill("offline-sign-in@example.com");
  await page.route("**/api/v1/auth/code", (route) => route.abort("failed"));
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.locator("form").getByRole("alert")).toHaveText("Could not connect. Check your connection and try again.");
  await expect(page.getByRole("button", { name: "Email me a sign-in code" })).toBeEnabled();
  await expect(page.getByLabel("Guardian email")).toHaveAttribute("aria-describedby", "sign-in-error");
  await page.unroute("**/api/v1/auth/code");
  await page.getByRole("button", { name: "Email me a sign-in code" }).click();
  await expect(page.getByLabel("Six-digit code")).toBeVisible();
});
