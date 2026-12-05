import { expect, type Page } from "@playwright/test";

export async function openManagementPage(
  page: Page,
  destination: "Manage" | "Catalog" | "Child Profiles",
) {
  await expect(page.locator(".tab-loading")).toHaveCount(0);
  const path =
    destination === "Catalog"
      ? "/home/catalog"
      : destination === "Child Profiles"
        ? "/home/child-profiles"
        : "/home";
  const current = new URL(page.url());
  if (
    current.pathname !== path ||
    (destination === "Manage" && current.searchParams.get("tab") !== "manage")
  ) {
    if (current.pathname !== "/home" || current.searchParams.get("tab") !== "manage") {
      await page
        .getByRole("navigation", { name: "Primary navigation" })
        .getByRole("link", { name: "Manage", exact: true })
        .click();
    }
    await expect(
      page.getByRole("heading", { name: "Manage", level: 1 }),
    ).toBeVisible();
    await expect(page.locator(".tab-loading")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
    if (destination !== "Manage") {
      await page
        .getByRole("navigation", { name: "Management" })
        .getByRole("link", { name: destination, exact: true })
        .click();
    }
  }
  await expect(
    page.getByRole("heading", { name: destination, level: 1 }),
  ).toBeVisible();
  await expect(page.locator(".tab-loading")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
}
