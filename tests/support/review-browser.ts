import { randomUUID } from "node:crypto";

import { expect, type Page } from "@playwright/test";

export async function signInReviewGuardian(page: Page, email: string) {
  await authenticateReviewGuardian(page, email);
  await page.goto("/home");
}

async function authenticateReviewGuardian(page: Page, email: string) {
  const requested = await page.request.post("/api/v1/auth/code", {
    data: { email },
  });
  expect(requested.ok()).toBe(true);
  const delivery = await page.request.get(
    `/api/test/email-code?email=${encodeURIComponent(email)}`,
  );
  expect(delivery.ok()).toBe(true);
  const { code } = await delivery.json();
  const session = await page.request.post("/api/v1/auth/session", {
    data: { email, code },
  });
  expect(session.ok()).toBe(true);
}

export async function createReviewHousehold(
  page: Page,
  name: string,
  bankDay = "SATURDAY",
) {
  await expect(page).toHaveURL(/\/home(?:[/?#]|$)/);
  const { householdId } = await seedReviewHousehold(page, name, [], bankDay);
  await page.goto(`/home?household=${householdId}&tab=manage`);
  await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
}

export async function seedReviewHousehold(
  page: Page,
  name: string,
  childNames: string[],
  bankDay = "SATURDAY",
) {
  const response = await page.request.post("/api/v1/households", {
    headers: { "idempotency-key": randomUUID() },
    data: {
      name,
      timeZone: "America/Los_Angeles",
      bankDay,
      currency: "USD",
      conversionRate: { stars: 3, minorUnits: 100 },
      awardWarningThreshold: 25,
    },
  });
  expect(response.ok()).toBe(true);
  const { data: { household } } = await response.json();
  const childProfileIds: Record<string, string> = {};
  for (const displayName of childNames) {
    const child = await page.request.post(`/api/v1/households/${household.id}/child-profiles`, {
      headers: { "idempotency-key": randomUUID() },
      data: { displayName },
    });
    expect(child.ok()).toBe(true);
    const { data: { childProfile } } = await child.json();
    expect(childProfile).toMatchObject({ displayName, availableStars: 0 });
    childProfileIds[displayName] = childProfile.id;
  }
  return { householdId: household.id as string, childProfileIds };
}

export async function createReviewChildProfile(page: Page, name: string) {
  const householdId = new URL(page.url()).searchParams.get("household");
  expect(householdId).toBeTruthy();
  const response = await page.request.post(
    `/api/v1/households/${householdId}/child-profiles`,
    {
      headers: { "idempotency-key": randomUUID() },
      data: { displayName: name },
    },
  );
  expect(response.ok()).toBe(true);
  const { data: { childProfile } } = await response.json();
  await page.goto(`/home?household=${householdId}`);
  const card = page.getByRole("article", { name: `${name} Child Profile`, exact: true });
  await expect(card).toBeVisible();
  await expect(card.getByText("Tentative Child Profile")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
  return childProfile.id as string;
}

export async function createReviewCatalogReward(
  page: Page,
  name: string,
  price: string,
) {
  const householdId = new URL(page.url()).searchParams.get("household");
  expect(householdId).toBeTruthy();
  const response = await page.request.post(
    `/api/v1/households/${householdId}/catalog`,
    { data: { commandId: randomUUID(), name, price: Number(price) } },
  );
  expect(response.ok()).toBe(true);
  const { data: { catalogReward } } = await response.json();
  expect(catalogReward).toMatchObject({
    name,
    currentPrice: Number(price),
    status: "ACTIVE",
  });
  await page.goto(`/home?household=${householdId}`);
  await expect(page.getByRole("heading", { name: "Guardian Home", level: 1 }))
    .toBeVisible();
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
}

export async function openReviewHousehold(
  page: Page,
  childNames = ["Mia", "Leo", "Noah"],
  bankDay = "SATURDAY",
) {
  const email = `review-${randomUUID()}@example.com`;
  await authenticateReviewGuardian(page, email);
  const { householdId } = await seedReviewHousehold(page, "Rivera Household", childNames, bankDay);
  await page.goto(`/home?household=${householdId}`);
  for (const name of childNames) {
    await expect(page.getByRole("article", { name: `${name} Child Profile` })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
  return householdId;
}
