import { randomUUID } from "node:crypto";

export async function createReviewHousehold(request) {
  const { household } = await request("/api/v1/households", {
    name: "Practice Household",
    timeZone: "America/Los_Angeles",
    bankDay: "SUNDAY",
    currency: "USD",
    conversionRate: { stars: 3, minorUnits: 100 },
    awardWarningThreshold: 25,
  });
  const root = `/api/v1/households/${household.id}`;
  const children = [];
  for (const [displayName, amount, note] of [
    ["Mia", 18, "Helped prepare dinner"],
    ["Leo", 12, "Put away the shared supplies"],
    ["Noah", 9, "Helped tidy the table"],
  ]) {
    const { childProfile } = await request(`${root}/child-profiles`, { displayName });
    await request(`${root}/star-awards`, {
      commandId: randomUUID(), childProfileId: childProfile.id, amount, note,
    });
    children.push(childProfile);
  }
  const { catalogReward } = await request(`${root}/catalog`, {
    commandId: randomUUID(), name: "Choose dessert", price: 6,
  });
  await request(`${root}/catalog`, {
    commandId: randomUUID(), name: "Choose a family activity", price: 12,
  });
  await request(`${root}/redemptions`, {
    commandId: randomUUID(), childProfileId: children[0].id, catalogRewardId: catalogReward.id,
  });
  return household;
}
