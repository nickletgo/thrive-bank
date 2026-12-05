import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";

import { offlineTest } from "../support/offline-browser";
import { openReviewHousehold } from "../support/review-browser";

offlineTest("Home catches up when another tab synchronizes after its document was rendered", async ({
  page, context, originConnection,
}) => {
  const householdId = await openReviewHousehold(page, ["Mia"]);
  const children = await page.request.get(`/api/v1/households/${householdId}/child-profiles`);
  expect(children.ok()).toBe(true);
  const { data: { childProfiles: [child] } } = await children.json();
  const held = originConnection.holdNextResponse("/home", { navigationOnly: true });
  const second = await context.newPage();
  try {
    const opening = second.goto(page.url());
    await held.started;
    const award = await page.request.post(`/api/v1/households/${householdId}/commands`, {
      data: { commands: [{
        commandId: randomUUID(),
        type: "STAR_AWARD",
        causalPredecessorIds: [],
        payload: { childProfileId: child.id, amount: 5, note: "Helped with dinner" },
      }] },
    });
    expect(award.ok()).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect(page.getByRole("article", { name: "Mia Child Profile" })
      .getByText("5 Stars", { exact: true })).toBeVisible();
    held.release();
    await opening;
    await expect(second.getByRole("article", { name: "Mia Child Profile" })
      .getByText("5 Stars", { exact: true })).toBeVisible();
  } finally {
    held.release();
    await second.close();
  }
});
