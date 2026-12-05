import { expect, test } from "@playwright/test";
import { createReviewHousehold } from "../../scripts/review-fixture.mjs";

test("operator creates three private practice Child Profiles through the normal interface", async ({ request }) => {
  const email = `practice-${crypto.randomUUID()}@example.com`;
  expect((await request.post("/api/v1/auth/code", { data: { email } })).status()).toBe(202);
  const codeResponse = await request.get(`/api/test/email-code?email=${encodeURIComponent(email)}`);
  const { code } = await codeResponse.json();
  expect((await request.post("/api/v1/auth/session", { data: { email, code } })).status()).toBe(200);

  const household = await createReviewHousehold(async (path: string, body: unknown) => {
    const response = await request.post(path, { data: body });
    expect(response.ok(), `Practice request failed: ${path}`).toBe(true);
    return (await response.json()).data;
  });
  const profiles = await request.get(`/api/v1/households/${household.id}/child-profiles`);
  expect((await profiles.json()).data.childProfiles).toMatchObject([
    { displayName: "Mia", availableStars: 12, reservedStars: 6 },
    { displayName: "Leo", availableStars: 12, reservedStars: 0 },
    { displayName: "Noah", availableStars: 9, reservedStars: 0 },
  ]);
});
