import { expect, it, vi } from "vitest";

it("initializes and validates public change envelopes when the offline client contracts load first", async () => {
  vi.resetModules();
  await import("@/server/offline-commands/contract");
  const { changesResponseSchema } = await import("@/server/star-ledger/contract");
  const result = changesResponseSchema.safeParse({
    data: {
      cursor: "opaque-server-cursor",
      hasMore: false,
      ledgerChanges: [],
      childProfiles: [],
      changes: [{
        id: "accepted-deletion",
        type: "COMMAND_ACCEPTED",
        commandType: "HOUSEHOLD_DELETE",
        result: { data: { deletedHouseholdId: "e6b9bcf1-560e-4bf0-815f-18c9c96e362b" } },
        acceptedAt: "2026-09-14T01:00:00.000Z",
      }],
    },
  });
  expect(result.success).toBe(true);
});
