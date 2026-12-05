import { expect, test } from "@playwright/test";

test("an all-archived Household explains how to restore existing Child Profiles", async ({ page }, testInfo) => {
  const request = page.request;
  const email = `archived-empty-${testInfo.project.name}-${Date.now()}@example.com`;
  expect((await request.post("/api/v1/auth/code", { data: { email } })).ok()).toBe(true);
  const delivery = await request.get(`/api/test/email-code?email=${encodeURIComponent(email)}`);
  const { code } = await delivery.json();
  expect((await request.post("/api/v1/auth/session", { data: { email, code } })).ok()).toBe(true);
  const householdResponse = await request.post("/api/v1/households", {
    data: {
      name: "Rivera Household",
      timeZone: "America/Los_Angeles",
      bankDay: "SATURDAY",
      currency: "USD",
      conversionRate: { stars: 3, minorUnits: 100 },
      awardWarningThreshold: 25,
    },
  });
  expect(householdResponse.ok()).toBe(true);
  const { data: { household } } = await householdResponse.json();
  const childProfileId = crypto.randomUUID();
  const commands = await request.post(`/api/v1/households/${household.id}/commands`, {
    data: { commands: [
      { commandId: childProfileId, type: "CHILD_PROFILE_CREATE",
        causalPredecessorIds: [], payload: { displayName: "Mia" } },
      { commandId: crypto.randomUUID(), type: "CHILD_PROFILE_ARCHIVE",
        causalPredecessorIds: [childProfileId], payload: { childProfileId } },
    ] },
  });
  expect((await commands.json()).data.outcomes.map((outcome: { status: string }) => outcome.status))
    .toEqual(["ACCEPTED", "ACCEPTED"]);
  await page.goto(`/home?household=${household.id}`);
  await expect(page.getByText(/No active Child Profiles/)).toBeVisible();
  await expect(page.getByText("Create the first Child Profile to start its Star Ledger.")).toHaveCount(0);
  await page.getByRole("link", { name: "Manage Child Profiles", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Child Profiles", level: 1 })).toBeVisible();
  await expect(page.getByRole("region", { name: "Manage Child Profiles" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Restore Mia" })).toBeVisible();
});
