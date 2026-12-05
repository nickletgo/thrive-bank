import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";

test.use({ serviceWorkers: "block" });

test("Guardian sign-in accepts input only after its handlers are ready", async ({ page }) => {
  let release!: () => void;
  const scripts = new Promise<void>((resolve) => { release = resolve; });
  await page.route((url) => url.pathname.startsWith("/_next/static/") && url.pathname.endsWith(".js"),
    async (route) => {
      await scripts;
      await route.continue();
    });
  try {
    await page.goto("/", { waitUntil: "commit" });
    const email = page.getByLabel("Guardian email");
    const requestCode = page.getByRole("button", { name: "Email me a sign-in code" });
    await expect(email).toBeVisible();
    await expect(email).toBeDisabled();
    await expect(requestCode).toBeDisabled();
    release();
    await expect(email).toBeEnabled();
    const address = `hydration-${randomUUID()}@example.com`;
    await email.fill(address);
    await requestCode.click();
    await expect(page.getByText(`Enter the code sent to ${address}`)).toBeVisible();
  } finally {
    release();
    await page.unrouteAll({ behavior: "wait" });
  }
});
