import { randomUUID } from "node:crypto";

import { expect, test } from "@playwright/test";
import { z } from "zod";

import { seedReviewHousehold, signInReviewGuardian } from "../support/review-browser";

test("preset REST operations require ownership and an active Child Profile", async ({ page, browser, request }) => {
  await signInReviewGuardian(page, `preset-owner-${randomUUID()}@example.com`);
  const { householdId, childProfileIds: { Leo: leo, Mia: mia } } =
    await seedReviewHousehold(page, "Rivera Household", ["Leo", "Mia"]);
  const household = `/api/v1/households/${householdId}`;
  const presets = (child: string) => `${household}/child-profiles/${child}/star-award-presets`;
  const note = "Finish an online lesson";

  const created = await page.request.post(presets(leo), {
    data: { amount: 3, note: "  Finish an   online lesson  " },
  });
  expect(created.status()).toBe(201);
  expect(created.headers()["cache-control"]).toBe("private, no-store");
  const result: unknown = await created.json();
  const { data: { preset: { id } } } = z.object({
    data: z.object({ preset: z.object({ id: z.uuid() }) }),
  }).parse(result);
  expect(result).toEqual({ data: { preset: { id, amount: 3, note } } });
  const updated = await page.request.patch(`${presets(leo)}/${id}`, { data: { amount: 4, note } });
  expect(updated.status()).toBe(200);
  expect(await updated.json()).toEqual({ data: { preset: { id, amount: 4, note } } });
  const list = await page.request.get(presets(leo));
  expect(list.status()).toBe(200);
  expect(list.headers()["cache-control"]).toBe("private, no-store");
  expect(await list.json()).toEqual({ data: { presets: [{ id, amount: 4, note }] } });

  expect(await (await page.request.get(presets(mia))).json()).toEqual({ data: { presets: [] } });
  expect((await page.request.patch(`${presets(mia)}/${id}`, { data: { amount: 6, note } })).status()).toBe(404);
  expect((await request.get(presets(leo))).status()).toBe(401);
  const other = await browser.newPage();
  await signInReviewGuardian(other, `preset-other-${randomUUID()}@example.com`);
  expect((await other.request.get(presets(leo))).status()).toBe(404);
  expect((await other.request.post(presets(leo), { data: { amount: 7, note } })).status()).toBe(404);
  expect((await other.request.patch(`${presets(leo)}/${id}`, { data: { amount: 7, note } })).status()).toBe(404);
  await other.close();

  for (const amount of [0, 1.5, 2_147_483_648]) {
    expect((await page.request.post(presets(leo), { data: { amount, note } })).status()).toBe(400);
  }
  for (const invalidNote of [" \n ", "x".repeat(121)]) {
    expect((await page.request.patch(`${presets(leo)}/${id}`, { data: { amount: 1, note: invalidNote } })).status()).toBe(400);
  }
  expect((await page.request.post(presets(leo), {
    data: "{", headers: { "content-type": "application/json" },
  })).status()).toBe(400);

  const sendLifecycle = async (type: string, payload: Record<string, string>) => {
    const response = await page.request.post(`${household}/commands`, {
      data: { commands: [{ commandId: randomUUID(), type, payload, causalPredecessorIds: [] }] },
    });
    expect(response.status()).toBe(200);
    expect(await response.json()).toMatchObject({ data: { outcomes: [{ status: "ACCEPTED" }] } });
  };
  await sendLifecycle("CHILD_PROFILE_ARCHIVE", { childProfileId: leo });
  expect((await page.request.get(presets(leo))).status()).toBe(404);
  expect((await page.request.post(presets(leo), { data: { amount: 4, note } })).status()).toBe(404);
  expect((await page.request.patch(`${presets(leo)}/${id}`, { data: { amount: 5, note } })).status()).toBe(404);
  await sendLifecycle("CHILD_PROFILE_RESTORE", { childProfileId: leo });
  expect(await (await page.request.get(presets(leo))).json()).toEqual({ data: { presets: [{ id, amount: 4, note }] } });
  await sendLifecycle("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household" });
  expect((await page.request.get(presets(leo))).status()).toBe(404);
});
