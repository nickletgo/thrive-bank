import { randomUUID } from "node:crypto";

import { drizzle } from "drizzle-orm/node-postgres";
import { eq, sql } from "drizzle-orm";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET as openApi } from "@/app/api/openapi.json/route";
import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createCatalogHandlers } from "@/server/catalog/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { createOfflineCommandHandlers } from "@/server/offline-commands/http";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import * as schema from "@/server/db/schema";
import { childProfile } from "@/server/db/schema";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("offline command and cursor REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("resumes a Child Profile History snapshot with complete Ledger Entries", async () => {
    const context = await createContext("history-snapshot-cursor@example.com");
    const initial = await context.starLedgerHandlers.ledger(
      new Request(`http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`, {
        headers: { cookie: context.cookie },
      }),
      context.householdId,
      context.childProfileId,
    );
    const snapshot = await initial.json();
    expect(snapshot.data.cursor).toEqual(expect.any(String));
    const commandId = randomUUID();
    const award = await context.starLedgerHandlers.award(
      new Request(`http://localhost/api/v1/households/${context.householdId}/star-awards`, {
        method: "POST",
        headers: { cookie: context.cookie, "content-type": "application/json" },
        body: JSON.stringify({
          commandId,
          childProfileId: context.childProfileId,
          amount: 12,
          note: "Helped with dinner",
        }),
      }),
      context.householdId,
    );
    expect(award.ok).toBe(true);
    const accepted = await award.json();
    const changes = await context.starLedgerHandlers.changes(
      changesRequest(context, snapshot.data.cursor),
      context.householdId,
    );
    const delta = await changes.json();
    expect(delta.data).toMatchObject({
      ledgerChanges: [{
        childProfileId: context.childProfileId,
        entry: accepted.data.ledgerEntry,
      }],
      childProfiles: [{
        id: context.childProfileId,
        displayName: "Mia",
        availableStars: 12,
        reservedStars: 0,
      }],
      hasMore: false,
    });
    const again = await context.starLedgerHandlers.changes(
      changesRequest(context, delta.data.cursor),
      context.householdId,
    );
    expect((await again.json()).data).toMatchObject({
      ledgerChanges: [],
      childProfiles: [],
      hasMore: false,
    });
  });

  it("paginates 101 complete Ledger Entries without gaps or duplicates", async () => {
    const context = await createContext("history-pages@example.com");
    const commands = Array.from({ length: 101 }, (_, index) => ({
      commandId: randomUUID(),
      type: "STAR_AWARD",
      causalPredecessorIds: [],
      payload: {
        childProfileId: context.childProfileId,
        amount: 1,
        note: `Batch award ${index + 1}`,
      },
    }));
    for (const batch of [commands.slice(0, 100), commands.slice(100)]) {
      const response = await context.handlers.process(
        commandRequest(context, { commands: batch }), context.householdId,
      );
      expect(response.ok).toBe(true);
    }
    const first = await context.starLedgerHandlers.changes(
      changesRequest(context), context.householdId,
    );
    const firstPage = (await first.json()).data;
    expect(firstPage.ledgerChanges).toHaveLength(100);
    expect(firstPage.hasMore).toBe(true);
    const second = await context.starLedgerHandlers.changes(
      changesRequest(context, firstPage.cursor), context.householdId,
    );
    const secondPage = (await second.json()).data;
    expect(secondPage.ledgerChanges).toHaveLength(1);
    expect(secondPage.hasMore).toBe(false);
    expect(secondPage.ledgerChanges[0].entry.note).toBe("Batch award 101");
    expect(secondPage.childProfiles[0].availableStars).toBe(101);
    const ids = [...firstPage.ledgerChanges, ...secondPage.ledgerChanges]
      .map((change: { entry: { id: string } }) => change.entry.id);
    expect(new Set(ids).size).toBe(101);
  });

  it("includes cancellation side effects and Correction links in History deltas", async () => {
    const context = await createContext("history-correction-delta@example.com");
    const reward = await createReward(context, "Movie night", 8);
    const setup = await context.handlers.process(commandRequest(context, {
      commands: [
        {
          commandId: randomUUID(), type: "STAR_AWARD", causalPredecessorIds: [],
          payload: { childProfileId: context.childProfileId, amount: 10, note: "Wrong amount" },
        },
        {
          commandId: randomUUID(), type: "REDEMPTION_CREATE", causalPredecessorIds: [],
          payload: { childProfileId: context.childProfileId, catalogRewardId: reward.id },
        },
      ],
    }), context.householdId);
    const before = (await setup.json()).data;
    const originalId = before.outcomes[0].result.data.ledgerEntry.id;
    const correction = await context.handlers.process(commandRequest(context, {
      commands: [{
        commandId: randomUUID(), type: "CORRECTION", causalPredecessorIds: [],
        payload: { ledgerEntryId: originalId, reason: "Entered the wrong amount" },
      }],
    }), context.householdId);
    expect((await correction.json()).data.outcomes[0].status).toBe("ACCEPTED");
    const response = await context.starLedgerHandlers.changes(
      changesRequest(context, before.cursor), context.householdId,
    );
    expect((await response.json()).data).toMatchObject({
      ledgerChanges: [
        { entry: { type: "REDEMPTION_CANCELLED", amount: 8 } },
        { entry: {
          type: "CORRECTION", amount: -10,
          correctedEntry: { id: originalId, type: "STAR_AWARD", amount: 10 },
        } },
      ],
      childProfiles: [{ availableStars: 0, reservedStars: 0 }],
    });
  });

  it("accepts a causally valid Star Award and Redemption in queue order", async () => {
    const context = await createContext("causal-chain@example.com");
    const reward = await createReward(context, "Movie night", 8);
    const awardCommandId = randomUUID();
    const redemptionCommandId = randomUUID();

    const response = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: awardCommandId,
            type: "STAR_AWARD",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              amount: 10,
              note: "Helped with dinner",
            },
          },
          {
            commandId: redemptionCommandId,
            type: "REDEMPTION_CREATE",
            causalPredecessorIds: [awardCommandId],
            payload: {
              childProfileId: context.childProfileId,
              catalogRewardId: reward.id,
            },
          },
        ],
      }),
      context.householdId,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId: awardCommandId,
            status: "ACCEPTED",
            result: {
              data: {
                childProfile: { availableStars: 10, reservedStars: 0 },
                ledgerEntry: { type: "STAR_AWARD", amount: 10 },
              },
            },
          },
          {
            commandId: redemptionCommandId,
            status: "ACCEPTED",
            result: {
              data: {
                childProfile: { availableStars: 2, reservedStars: 8 },
                redemption: { rewardName: "Movie night", status: "PENDING" },
              },
            },
          },
        ],
        cursor: expect.any(String),
      },
    });

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 2, reservedStars: 8 },
        ledgerEntries: [
          { type: "REDEMPTION_RESERVED" },
          { type: "STAR_AWARD" },
        ],
      },
    });
  });

  it("orders a causally valid command chain by explicit predecessor IDs", async () => {
    const context = await createContext("topological-chain@example.com");
    const reward = await createReward(context, "Movie night", 8);
    const awardCommandId = randomUUID();
    const redemptionCommandId = randomUUID();

    const response = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: redemptionCommandId,
            type: "REDEMPTION_CREATE",
            causalPredecessorIds: [awardCommandId],
            payload: {
              childProfileId: context.childProfileId,
              catalogRewardId: reward.id,
            },
          },
          {
            commandId: awardCommandId,
            type: "STAR_AWARD",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              amount: 10,
              note: "Helped with dinner",
            },
          },
        ],
      }),
      context.householdId,
    );

    await expect(response.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          { commandId: awardCommandId, status: "ACCEPTED" },
          { commandId: redemptionCommandId, status: "ACCEPTED" },
        ],
      },
    });
  });

  it("rejects every dependent of a rejected prerequisite without orphaned side effects", async () => {
    const context = await createContext("rejected-dependent@example.com");
    const reward = await createReward(context, "Movie night", 8);
    const rejectedRedemptionId = randomUUID();
    const dependentAwardId = randomUUID();

    const response = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: rejectedRedemptionId,
            type: "REDEMPTION_CREATE",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              catalogRewardId: reward.id,
            },
          },
          {
            commandId: dependentAwardId,
            type: "STAR_AWARD",
            causalPredecessorIds: [rejectedRedemptionId],
            payload: {
              childProfileId: context.childProfileId,
              amount: 10,
              note: "Must not become an orphan",
            },
          },
        ],
      }),
      context.householdId,
    );

    await expect(response.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId: rejectedRedemptionId,
            status: "REJECTED",
            error: { code: "INSUFFICIENT_AVAILABLE_STARS" },
          },
          {
            commandId: dependentAwardId,
            status: "REJECTED",
            error: { code: "CAUSAL_PREDECESSOR_REJECTED" },
          },
        ],
      },
    });

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 0, reservedStars: 0 },
        ledgerEntries: [],
      },
    });
  });

  it("returns the original typed rejection when a stale command is retried after server state changes", async () => {
    const context = await createContext("durable-rejection@example.com");
    const reward = await createReward(context, "Movie night", 8);
    const commandId = randomUUID();
    const body = {
      commands: [
        {
          commandId,
          type: "REDEMPTION_CREATE",
          causalPredecessorIds: [],
          payload: {
            childProfileId: context.childProfileId,
            catalogRewardId: reward.id,
          },
        },
      ],
    };

    const rejected = await context.handlers.process(
      commandRequest(context, body),
      context.householdId,
    );
    await expect(rejected.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId,
            status: "REJECTED",
            error: { code: "INSUFFICIENT_AVAILABLE_STARS" },
          },
        ],
      },
    });

    await context.starLedgerHandlers.award(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/star-awards`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: context.cookie,
          },
          body: JSON.stringify({
            commandId: randomUUID(),
            childProfileId: context.childProfileId,
            amount: 10,
            note: "Helped with dinner",
          }),
        },
      ),
      context.householdId,
    );

    const retried = await context.handlers.process(
      commandRequest(context, body),
      context.householdId,
    );
    await expect(retried.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId,
            status: "REJECTED",
            error: { code: "INSUFFICIENT_AVAILABLE_STARS" },
          },
        ],
      },
    });

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 10, reservedStars: 0 },
        ledgerEntries: [{ type: "STAR_AWARD" }],
      },
    });
  });

  it("revalidates a queued command against server state on its first delivery", async () => {
    const context = await createContext("stale-first-delivery@example.com");
    const queuedReward = await createReward(context, "Movie night", 8);
    const acceptedReward = await createReward(context, "Bike ride", 8);
    await context.starLedgerHandlers.award(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/star-awards`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: context.cookie,
          },
          body: JSON.stringify({
            commandId: randomUUID(),
            childProfileId: context.childProfileId,
            amount: 10,
            note: "Helped with dinner",
          }),
        },
      ),
      context.householdId,
    );
    const queuedCommandId = randomUUID();
    const queuedWhileValid = {
      commands: [
        {
          commandId: queuedCommandId,
          type: "REDEMPTION_CREATE",
          causalPredecessorIds: [],
          payload: {
            childProfileId: context.childProfileId,
            catalogRewardId: queuedReward.id,
          },
        },
      ],
    };

    const acceptedBeforeDelivery = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: randomUUID(),
            type: "REDEMPTION_CREATE",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              catalogRewardId: acceptedReward.id,
            },
          },
        ],
      }),
      context.householdId,
    );
    await expect(acceptedBeforeDelivery.json()).resolves.toMatchObject({
      data: { outcomes: [{ status: "ACCEPTED" }] },
    });

    const firstDelivery = await context.handlers.process(
      commandRequest(context, queuedWhileValid),
      context.householdId,
    );
    await expect(firstDelivery.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId: queuedCommandId,
            status: "REJECTED",
            error: { code: "INSUFFICIENT_AVAILABLE_STARS" },
          },
        ],
      },
    });

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 2, reservedStars: 8 },
        ledgerEntries: [
          { type: "REDEMPTION_RESERVED", note: "Bike ride" },
          { type: "STAR_AWARD" },
        ],
      },
    });
  });

  it("processes concurrent duplicate delivery once and returns the same accepted result", async () => {
    const context = await createContext("concurrent-retry@example.com");
    const commandId = randomUUID();
    const body = {
      commands: [
        {
          commandId,
          type: "STAR_AWARD",
          causalPredecessorIds: [],
          payload: {
            childProfileId: context.childProfileId,
            amount: 7,
            note: "Helped with dinner",
          },
        },
      ],
    };

    const [first, second] = await Promise.all([
      context.handlers.process(
        commandRequest(context, body),
        context.householdId,
      ),
      context.handlers.process(
        commandRequest(context, body),
        context.householdId,
      ),
    ]);
    const [firstBody, secondBody] = await Promise.all([
      first.json(),
      second.json(),
    ]);
    expect(secondBody).toEqual(firstBody);

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 7 },
        ledgerEntries: [{ type: "STAR_AWARD", amount: 7 }],
      },
    });
  });

  it("creates a Child Profile through the common Command ID envelope and replays it once", async () => {
    const context = await createContext("offline-child@example.com");
    const commandId = randomUUID();
    const body = {
      commands: [
        {
          commandId,
          type: "CHILD_PROFILE_CREATE",
          causalPredecessorIds: [],
          payload: { displayName: "  Leo   James  " },
        },
      ],
    };

    const created = await context.handlers.process(
      commandRequest(context, body),
      context.householdId,
    );
    expect(created.status).toBe(200);
    const createdResult = await created.json();
    expect(createdResult).toMatchObject({
      data: {
        outcomes: [
          {
            commandId,
            status: "ACCEPTED",
            result: {
              data: {
                childProfile: {
                  id: expect.any(String),
                  displayName: "Leo James",
                  availableStars: 0,
                  reservedStars: 0,
                },
              },
            },
          },
        ],
      },
    });

    const retried = await context.handlers.process(
      commandRequest(context, body),
      context.householdId,
    );
    await expect(retried.json()).resolves.toEqual(createdResult);

    const conflicting = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId,
            type: "STAR_AWARD",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              amount: 3,
              note: "Different action",
            },
          },
        ],
      }),
      context.householdId,
    );
    await expect(conflicting.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId,
            status: "REJECTED",
            error: { code: "COMMAND_ID_CONFLICT" },
          },
        ],
      },
    });

    const profiles = await createChildProfileHandlers(
      testDatabase.db,
      context.auth,
    ).list(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
    );
    const profileResult = await profiles.json();
    expect(profileResult.data.childProfiles).toHaveLength(2);
    expect(profileResult.data.childProfiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ displayName: "Mia" }),
        expect.objectContaining({ displayName: "Leo James" }),
      ]),
    );
  });

  it("creates and changes Catalog Rewards through the common queue", async () => {
    const context = await createContext("offline-catalog@example.com");
    const createCommandId = randomUUID();
    const created = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: createCommandId,
            type: "CATALOG_REWARD_CREATE",
            causalPredecessorIds: [],
            payload: { name: "Bike ride", price: 6 },
          },
        ],
      }),
      context.householdId,
    );
    const createdBody = await created.json();
    expect(createdBody).toMatchObject({
      data: {
        outcomes: [
          {
            commandId: createCommandId,
            status: "ACCEPTED",
            result: {
              data: {
                catalogReward: {
                  id: expect.any(String),
                  name: "Bike ride",
                  currentPrice: 6,
                },
              },
            },
          },
        ],
      },
    });
    const rewardId =
      createdBody.data.outcomes[0].result.data.catalogReward.id as string;
    const priceCommandId = randomUUID();
    const removalCommandId = randomUUID();

    const changed = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: priceCommandId,
            type: "CATALOG_REWARD_CHANGE_PRICE",
            causalPredecessorIds: [createCommandId],
            payload: { catalogRewardId: rewardId, price: 9 },
          },
          {
            commandId: removalCommandId,
            type: "CATALOG_REWARD_REMOVE",
            causalPredecessorIds: [priceCommandId],
            payload: { catalogRewardId: rewardId },
          },
        ],
      }),
      context.householdId,
    );
    await expect(changed.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId: priceCommandId,
            status: "ACCEPTED",
            result: {
              data: {
                catalogReward: {
                  currentPrice: 6,
                  upcomingChange: { type: "PRICE_CHANGE", price: 9 },
                },
              },
            },
          },
          {
            commandId: removalCommandId,
            status: "ACCEPTED",
            result: {
              data: {
                catalogReward: {
                  currentPrice: 6,
                  upcomingChange: { type: "REMOVAL" },
                },
              },
            },
          },
        ],
      },
    });

    const suspendTarget = await createReward(
      context,
      "Backyard campout",
      12,
    );
    const suspendCommandId = randomUUID();
    const suspended = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: suspendCommandId,
            type: "CATALOG_REWARD_SUSPEND",
            causalPredecessorIds: [],
            payload: { catalogRewardId: suspendTarget.id },
          },
        ],
      }),
      context.householdId,
    );
    await expect(suspended.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId: suspendCommandId,
            status: "ACCEPTED",
            result: {
              data: { catalogReward: { status: "SUSPENDED" } },
            },
          },
        ],
      },
    });
  });

  it("accepts the first Redemption resolution and rejects the later incompatible command without duplicate effects", async () => {
    const context = await createContext("offline-redemption-resolution@example.com");
    const reward = await createReward(context, "Movie night", 8);
    const setup = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: randomUUID(),
            type: "STAR_AWARD",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              amount: 10,
              note: "Helped with dinner",
            },
          },
          {
            commandId: randomUUID(),
            type: "REDEMPTION_CREATE",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              catalogRewardId: reward.id,
            },
          },
        ],
      }),
      context.householdId,
    );
    const setupBody = await setup.json();
    const redemptionId =
      setupBody.data.outcomes[1].result.data.redemption.id as string;
    const fulfillCommandId = randomUUID();
    const cancelCommandId = randomUUID();

    const resolved = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: fulfillCommandId,
            type: "REDEMPTION_FULFILL",
            causalPredecessorIds: [],
            payload: { redemptionId, note: "Family movie watched" },
          },
          {
            commandId: cancelCommandId,
            type: "REDEMPTION_CANCEL",
            causalPredecessorIds: [fulfillCommandId],
            payload: { redemptionId, reason: "Changed their mind" },
          },
        ],
      }),
      context.householdId,
    );

    await expect(resolved.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId: fulfillCommandId,
            status: "ACCEPTED",
            result: {
              data: {
                redemption: { id: redemptionId, status: "FULFILLED" },
                childProfile: { availableStars: 2, reservedStars: 0 },
              },
            },
          },
          {
            commandId: cancelCommandId,
            status: "REJECTED",
            error: {
              code: "REDEMPTION_NOT_PENDING",
              message: "That Redemption is no longer pending.",
            },
          },
        ],
      },
    });

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 2, reservedStars: 0 },
        ledgerEntries: [
          { type: "REDEMPTION_FULFILLED" },
          { type: "REDEMPTION_RESERVED" },
          { type: "STAR_AWARD" },
        ],
      },
    });
  });

  it("resolves an undeclared conflict between two Redemption commands by server acceptance order", async () => {
    const context = await createContext(
      "offline-redemption-race@example.com",
    );
    const reward = await createReward(context, "Movie night", 8);
    const setup = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: randomUUID(),
            type: "STAR_AWARD",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              amount: 10,
              note: "Helped with dinner",
            },
          },
          {
            commandId: randomUUID(),
            type: "REDEMPTION_CREATE",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              catalogRewardId: reward.id,
            },
          },
        ],
      }),
      context.householdId,
    );
    const setupBody = await setup.json();
    const redemptionId =
      setupBody.data.outcomes[1].result.data.redemption.id as string;
    const fulfillCommandId = randomUUID();
    const cancelCommandId = randomUUID();

    // Neither command declares the other as a causal predecessor: this is
    // two independent Guardian actions racing on the same Redemption, not a
    // causally dependent chain. The server must still resolve the conflict
    // deterministically by acceptance order rather than relying on a
    // declared causal link.
    const resolved = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: fulfillCommandId,
            type: "REDEMPTION_FULFILL",
            causalPredecessorIds: [],
            payload: { redemptionId, note: "Family movie watched" },
          },
          {
            commandId: cancelCommandId,
            type: "REDEMPTION_CANCEL",
            causalPredecessorIds: [],
            payload: { redemptionId, reason: "Changed their mind" },
          },
        ],
      }),
      context.householdId,
    );

    await expect(resolved.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId: fulfillCommandId,
            status: "ACCEPTED",
            result: {
              data: {
                redemption: { id: redemptionId, status: "FULFILLED" },
              },
            },
          },
          {
            commandId: cancelCommandId,
            status: "REJECTED",
            error: {
              code: "REDEMPTION_NOT_PENDING",
              message: "That Redemption is no longer pending.",
            },
          },
        ],
      },
    });

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 2, reservedStars: 0 },
        ledgerEntries: [
          { type: "REDEMPTION_FULFILLED" },
          { type: "REDEMPTION_RESERVED" },
          { type: "STAR_AWARD" },
        ],
      },
    });
  });

  it("treats a retried command as the same idempotent request regardless of JSON key order", async () => {
    const context = await createContext("offline-idempotency-order@example.com");
    const commandId = randomUUID();
    const original = {
      commandId,
      type: "STAR_AWARD",
      causalPredecessorIds: [],
      payload: {
        childProfileId: context.childProfileId,
        amount: 10,
        note: "Helped with dinner",
      },
    };
    // Same command, but re-keyed: payload fields reordered and top-level
    // fields reordered, exactly as a client re-serializing the same
    // logical retry from a different code path might produce.
    const reordered = {
      payload: {
        note: "Helped with dinner",
        amount: 10,
        childProfileId: context.childProfileId,
      },
      causalPredecessorIds: [],
      type: "STAR_AWARD",
      commandId,
    };

    const first = await context.handlers.process(
      commandRequest(context, { commands: [original] }),
      context.householdId,
    );
    const firstBody = await first.json();
    expect(firstBody.data.outcomes[0]).toMatchObject({
      commandId,
      status: "ACCEPTED",
    });

    const retried = await context.handlers.process(
      commandRequest(context, { commands: [reordered] }),
      context.householdId,
    );
    const retriedBody = await retried.json();
    expect(retriedBody.data.outcomes[0]).toMatchObject({
      commandId,
      status: "ACCEPTED",
    });
    expect(retriedBody.data.outcomes[0].result).toEqual(
      firstBody.data.outcomes[0].result,
    );

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    // The retry must not repeat the award's side effect: only one
    // STAR_AWARD ledger entry should exist despite two requests.
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 10, reservedStars: 0 },
        ledgerEntries: [{ type: "STAR_AWARD" }],
      },
    });
  });

  it("records a Purchase Contribution through the common queue without spending Tentative Stars twice", async () => {
    const context = await createContext("offline-contribution@example.com");
    const awardCommandId = randomUUID();
    const contributionCommandId = randomUUID();
    const response = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: awardCommandId,
            type: "STAR_AWARD",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              amount: 10,
              note: "Helped with dinner",
            },
          },
          {
            commandId: contributionCommandId,
            type: "PURCHASE_CONTRIBUTION",
            causalPredecessorIds: [awardCommandId],
            payload: {
              childProfileId: context.childProfileId,
              itemDescription: "Sketchbook",
              itemPriceMinorUnits: 200,
              starAmount: 3,
            },
          },
        ],
      }),
      context.householdId,
    );

    await expect(response.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          { commandId: awardCommandId, status: "ACCEPTED" },
          {
            commandId: contributionCommandId,
            status: "ACCEPTED",
            result: {
              data: {
                childProfile: { availableStars: 7, reservedStars: 0 },
                purchaseContribution: {
                  itemDescription: "Sketchbook",
                  starAmount: 3,
                  roundedValueMinorUnits: 100,
                },
              },
            },
          },
        ],
      },
    });
  });

  it("appends a Correction through the common queue and preserves the original Ledger Entry", async () => {
    const context = await createContext("offline-correction@example.com");
    const awarded = await context.starLedgerHandlers.award(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/star-awards`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: context.cookie,
          },
          body: JSON.stringify({
            commandId: randomUUID(),
            childProfileId: context.childProfileId,
            amount: 5,
            note: "Entered twice",
          }),
        },
      ),
      context.householdId,
    );
    const awardBody = await awarded.json();
    const ledgerEntryId = awardBody.data.ledgerEntry.id as string;
    const commandId = randomUUID();

    const response = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId,
            type: "CORRECTION",
            causalPredecessorIds: [],
            payload: {
              ledgerEntryId,
              reason: "This award was entered twice",
            },
          },
        ],
      }),
      context.householdId,
    );

    await expect(response.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId,
            status: "ACCEPTED",
            result: {
              data: {
                childProfile: { availableStars: 0, reservedStars: 0 },
                ledgerEntry: {
                  type: "CORRECTION",
                  amount: -5,
                  correctedEntry: { id: ledgerEntryId },
                },
              },
            },
          },
        ],
      },
    });
  });

  it("records an Error Acknowledgment through the common queue with no Star effect", async () => {
    const context = await createContext("offline-acknowledgment@example.com");
    const reward = await createReward(context, "Movie night", 8);
    await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: randomUUID(),
            type: "STAR_AWARD",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              amount: 10,
              note: "Helped with dinner",
            },
          },
          {
            commandId: randomUUID(),
            type: "REDEMPTION_CREATE",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              catalogRewardId: reward.id,
            },
          },
        ],
      }),
      context.householdId,
    );
    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    const ledgerBody = await ledger.json();
    const reservedEntry = ledgerBody.data.ledgerEntries.find(
      (entry: { type: string }) => entry.type === "REDEMPTION_RESERVED",
    );
    expect(reservedEntry).toBeDefined();
    const commandId = randomUUID();

    const response = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId,
            type: "ERROR_ACKNOWLEDGMENT",
            causalPredecessorIds: [],
            payload: {
              ledgerEntryId: reservedEntry.id,
              reason: "Recording the mistake without changing Stars",
            },
          },
        ],
      }),
      context.householdId,
    );

    await expect(response.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId,
            status: "ACCEPTED",
            result: {
              data: {
                childProfile: { availableStars: 2, reservedStars: 8 },
                ledgerEntry: {
                  type: "ERROR_ACKNOWLEDGMENT",
                  amount: 0,
                  correctedEntry: { id: reservedEntry.id },
                },
              },
            },
          },
        ],
      },
    });
  });

  it("accepts the first conflicting Correction outcome and rejects the later resolution", async () => {
    const context = await createContext("offline-correction-conflict@example.com");
    const awarded = await context.starLedgerHandlers.award(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/star-awards`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: context.cookie,
          },
          body: JSON.stringify({
            commandId: randomUUID(),
            childProfileId: context.childProfileId,
            amount: 5,
            note: "Entered twice",
          }),
        },
      ),
      context.householdId,
    );
    const awardBody = await awarded.json();
    const ledgerEntryId = awardBody.data.ledgerEntry.id as string;
    const correctionCommandId = randomUUID();
    const acknowledgmentCommandId = randomUUID();

    const response = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: correctionCommandId,
            type: "CORRECTION",
            causalPredecessorIds: [],
            payload: { ledgerEntryId, reason: "Entered twice" },
          },
          {
            commandId: acknowledgmentCommandId,
            type: "ERROR_ACKNOWLEDGMENT",
            causalPredecessorIds: [],
            payload: {
              ledgerEntryId,
              reason: "Competing resolution",
            },
          },
        ],
      }),
      context.householdId,
    );

    await expect(response.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          { commandId: correctionCommandId, status: "ACCEPTED" },
          {
            commandId: acknowledgmentCommandId,
            status: "REJECTED",
            error: { code: "LEDGER_ENTRY_ALREADY_REVERSED" },
          },
        ],
      },
    });
  });

  it("completes Bank Day through the common queue after every review section is acknowledged", async () => {
    const context = await createContext("offline-bank-day@example.com");
    await testDatabase.db
      .update(childProfile)
      .set({ createdAt: new Date(Date.now() - 14 * 86_400_000) })
      .where(eq(childProfile.id, context.childProfileId));
    const commandId = randomUUID();

    const response = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId,
            type: "BANK_DAY_COMPLETE",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              choice: "KEEP",
              acknowledgments: {
                starAwards: true,
                pendingRedemptions: true,
                availableAndReservedStars: true,
                upcomingCatalogChanges: true,
              },
            },
          },
        ],
      }),
      context.householdId,
    );

    await expect(response.json()).resolves.toMatchObject({
      data: {
        outcomes: [
          {
            commandId,
            status: "ACCEPTED",
            result: {
              data: {
                completion: {
                  commandId,
                  childProfileId: context.childProfileId,
                  choice: "KEEP",
                },
                childProfile: {
                  id: context.childProfileId,
                  bankDayStatus: "NOT_DUE",
                },
              },
            },
          },
        ],
      },
    });
  });

  it("accepts a legacy Bank Day envelope and returns its original result on retry", async () => {
    const bankDay = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Los_Angeles",
      weekday: "long",
    }).format(new Date()).toUpperCase();
    const context = await createContext("legacy-bank-day@example.com", bankDay);
    const command = {
      commandId: randomUUID(),
      type: "BANK_DAY_COMPLETE",
      causalPredecessorIds: [],
      payload: {
        childProfileId: context.childProfileId,
        choice: "KEEP",
        acknowledgments: {
          starAwards: true,
          pendingRedemptions: true,
          balances: true,
          upcomingCatalogChanges: true,
        },
      },
    };
    const first = await context.handlers.process(
      commandRequest(context, { commands: [command] }),
      context.householdId,
    );
    expect(first.status).toBe(200);
    const original = await first.json();
    expect(original.data.outcomes).toEqual([
      expect.objectContaining({
        commandId: command.commandId,
        status: "ACCEPTED",
        result: {
          data: expect.objectContaining({
            completion: expect.objectContaining({
              commandId: command.commandId,
              childProfileId: context.childProfileId,
              choice: "KEEP",
            }),
          }),
        },
      }),
    ]);
    const retry = await context.handlers.process(
      commandRequest(context, { commands: [command] }),
      context.householdId,
    );
    expect(retry.status).toBe(200);
    expect((await retry.json()).data.outcomes).toEqual(original.data.outcomes);
  });

  it("resolves a causally referenced Redemption before completing Bank Day", async () => {
    const context = await createContext("offline-redeem-bank-day@example.com");
    await testDatabase.db
      .update(childProfile)
      .set({ createdAt: new Date(Date.now() - 14 * 86_400_000) })
      .where(eq(childProfile.id, context.childProfileId));
    await context.starLedgerHandlers.award(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/star-awards`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: context.cookie,
          },
          body: JSON.stringify({
            commandId: randomUUID(),
            childProfileId: context.childProfileId,
            amount: 10,
            note: "Helped with dinner",
          }),
        },
      ),
      context.householdId,
    );
    const reward = await createReward(context, "Movie night", 8);
    const redemptionCommandId = randomUUID();
    const bankDayCommandId = randomUUID();

    const response = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: redemptionCommandId,
            type: "REDEMPTION_CREATE",
            causalPredecessorIds: [],
            payload: {
              childProfileId: context.childProfileId,
              catalogRewardId: reward.id,
            },
          },
          {
            commandId: bankDayCommandId,
            type: "BANK_DAY_COMPLETE",
            causalPredecessorIds: [redemptionCommandId],
            payload: {
              childProfileId: context.childProfileId,
              choice: "REDEEM",
              redemptionCommandId,
              acknowledgments: {
                starAwards: true,
                pendingRedemptions: true,
                availableAndReservedStars: true,
                upcomingCatalogChanges: true,
              },
            },
          },
        ],
      }),
      context.householdId,
    );
    const body = await response.json();

    expect(body).toMatchObject({
      data: {
        outcomes: [
          {
            commandId: redemptionCommandId,
            status: "ACCEPTED",
            result: {
              data: { redemption: { id: expect.any(String) } },
            },
          },
          {
            commandId: bankDayCommandId,
            status: "ACCEPTED",
            result: {
              data: {
                completion: {
                  choice: "REDEEM",
                  redemptionId: expect.any(String),
                },
              },
            },
          },
        ],
      },
    });
    expect(
      body.data.outcomes[1].result.data.completion.redemptionId,
    ).toBe(body.data.outcomes[0].result.data.redemption.id);
  });

  it("continues incrementally from an opaque Household cursor across non-Ledger commands", async () => {
    const context = await createContext("offline-cursor@example.com");
    const catalogCommandId = randomUUID();
    const catalogProcessed = await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: catalogCommandId,
            type: "CATALOG_REWARD_CREATE",
            causalPredecessorIds: [],
            payload: { name: "Bike ride", price: 6 },
          },
        ],
      }),
      context.householdId,
    );
    const catalogProcessedBody = await catalogProcessed.json();
    const caughtUp = await context.starLedgerHandlers.changes(
      changesRequest(context, catalogProcessedBody.data.cursor),
      context.householdId,
    );
    await expect(caughtUp.json()).resolves.toMatchObject({
      data: { changes: [] },
    });

    const first = await context.starLedgerHandlers.changes(
      changesRequest(context),
      context.householdId,
    );
    const firstBody = await first.json();
    expect(firstBody).toMatchObject({
      data: {
        changes: [
          {
            id: catalogCommandId,
            type: "COMMAND_ACCEPTED",
            commandType: "CATALOG_REWARD_CREATE",
          },
        ],
        cursor: expect.any(String),
      },
    });
    expect(firstBody.data.cursor).not.toContain(catalogCommandId);

    const childCommandId = randomUUID();
    await context.handlers.process(
      commandRequest(context, {
        commands: [
          {
            commandId: childCommandId,
            type: "CHILD_PROFILE_CREATE",
            causalPredecessorIds: [],
            payload: { displayName: "Noah" },
          },
        ],
      }),
      context.householdId,
    );

    const continued = await context.starLedgerHandlers.changes(
      changesRequest(context, firstBody.data.cursor),
      context.householdId,
    );
    await expect(continued.json()).resolves.toMatchObject({
      data: {
        changes: [
          {
            id: childCommandId,
            type: "COMMAND_ACCEPTED",
            commandType: "CHILD_PROFILE_CREATE",
          },
        ],
      },
    });
  });

  it("does not advance a Household cursor past a transaction that commits later", async () => {
    const context = await createContext("offline-cursor-race@example.com");
    const lateCommandId = randomUUID();
    const earlyCommandId = randomUUID();
    let lateRequest: Promise<Response> | undefined;
    let earlyRequest: Promise<Response> | undefined;

    await testDatabase.db.execute(
      sql.raw(`
        create table cursor_commit_gate (
          id integer primary key,
          blocked_command_id text not null
        )
      `),
    );
    await testDatabase.db.execute(sql`
      insert into cursor_commit_gate (id, blocked_command_id)
      values (1, ${lateCommandId})
    `);
    await testDatabase.db.execute(
      sql.raw(`
        create function block_cursor_commit() returns trigger
        language plpgsql as $$
        begin
          if new.command_id = (
            select blocked_command_id from cursor_commit_gate where id = 1
          ) then
            perform pg_sleep(5);
          end if;
          return new;
        end
        $$
      `),
    );
    await testDatabase.db.execute(
      sql.raw(`
        create trigger block_cursor_commit_trigger
        after insert on offline_command_outcome
        for each row execute function block_cursor_commit()
      `),
    );

    let firstBody: {
      data: {
        changes: Array<{ id: string }>;
        cursor: string;
      };
    };
    try {
      lateRequest = context.handlers.process(
        commandRequest(context, {
          commands: [
            {
              commandId: lateCommandId,
              type: "CHILD_PROFILE_CREATE",
              causalPredecessorIds: [],
              payload: { displayName: "Late commit" },
            },
          ],
        }),
        context.householdId,
      );
      await waitFor(async () => {
        const sleeping = await testDatabase.db.execute<{
          count: number;
        }>(
          sql`
            select count(*)::integer as count
            from pg_stat_activity
            where wait_event = 'PgSleep'
          `,
        );
        return Number(sleeping.rows[0]?.count ?? 0) > 0;
      });

      let earlySettled = false;
      earlyRequest = context.handlers
        .process(
          commandRequest(context, {
            commands: [
              {
                commandId: earlyCommandId,
                type: "CHILD_PROFILE_CREATE",
                causalPredecessorIds: [],
                payload: { displayName: "Early commit" },
              },
            ],
          }),
          context.householdId,
        )
        .then((response) => {
          earlySettled = true;
          return response;
        });
      await waitFor(() => earlySettled, 1_000).catch(() => undefined);

      const first = await context.starLedgerHandlers.changes(
        changesRequest(context),
        context.householdId,
      );
      firstBody = await first.json();
    } finally {
      await Promise.all([lateRequest, earlyRequest].filter(Boolean));
      await testDatabase.db.execute(
        sql.raw(
          "drop trigger if exists block_cursor_commit_trigger on offline_command_outcome",
        ),
      );
      await testDatabase.db.execute(
        sql.raw("drop function if exists block_cursor_commit()"),
      );
      await testDatabase.db.execute(
        sql.raw("drop table if exists cursor_commit_gate"),
      );
    }

    const continued = await context.starLedgerHandlers.changes(
      changesRequest(context, firstBody!.data.cursor),
      context.householdId,
    );
    const continuedBody = await continued.json();
    expect([
      ...firstBody!.data.changes,
      ...continuedBody.data.changes,
    ].map((change: { id: string }) => change.id)).toEqual(
      expect.arrayContaining([lateCommandId, earlyCommandId]),
    );
  }, 20_000);

  it("does not expose command outcomes or cursors across Household authorization boundaries", async () => {
    const owner = await createContext("sync-isolation-owner@example.com");
    const other = await createContext("sync-isolation-other@example.com");
    const commandId = randomUUID();
    await owner.handlers.process(
      commandRequest(owner, {
        commands: [
          {
            commandId,
            type: "STAR_AWARD",
            causalPredecessorIds: [],
            payload: {
              childProfileId: owner.childProfileId,
              amount: 4,
              note: "Private Household action",
            },
          },
        ],
      }),
      owner.householdId,
    );

    const isolatedCommand = await other.handlers.process(
      commandRequest(
        { cookie: other.cookie, householdId: owner.householdId },
        {
          commands: [
            {
              commandId,
              type: "STAR_AWARD",
              causalPredecessorIds: [],
              payload: {
                childProfileId: owner.childProfileId,
                amount: 4,
                note: "Private Household action",
              },
            },
          ],
        },
      ),
      owner.householdId,
    );
    expect(isolatedCommand.status).toBe(404);
    await expect(isolatedCommand.json()).resolves.toMatchObject({
      error: { code: "HOUSEHOLD_NOT_FOUND" },
    });

    const isolatedChanges = await other.starLedgerHandlers.changes(
      changesRequest({
        cookie: other.cookie,
        householdId: owner.householdId,
      }),
      owner.householdId,
    );
    expect(isolatedChanges.status).toBe(404);
    await expect(isolatedChanges.json()).resolves.toMatchObject({
      error: { code: "HOUSEHOLD_NOT_FOUND" },
    });
  });

  it("completes more concurrent command requests than the database pool maximum", async () => {
    const context = await createContext("pool-concurrency@example.com");
    const poolMaximum = 2;
    const pool = new Pool({
      connectionString: testDatabase.connectionString,
      max: poolMaximum,
      connectionTimeoutMillis: 1_000,
    });
    const limitedDb = drizzle(pool, { schema });
    const handlers = createOfflineCommandHandlers(limitedDb, context.auth);

    try {
      const responses = await Promise.all(
        Array.from({ length: poolMaximum + 1 }, (_, index) =>
          handlers.process(
            commandRequest(context, {
              commands: [
                {
                  commandId: randomUUID(),
                  type: "STAR_AWARD",
                  causalPredecessorIds: [],
                  payload: {
                    childProfileId: context.childProfileId,
                    amount: 1,
                    note: `Concurrent award ${index + 1}`,
                  },
                },
              ],
            }),
            context.householdId,
          ),
        ),
      );

      expect(responses).toHaveLength(poolMaximum + 1);
      expect(responses.every((response) => response.ok)).toBe(true);
      await expect(
        Promise.all(responses.map((response) => response.json())),
      ).resolves.toEqual(
        expect.arrayContaining(
          Array.from({ length: poolMaximum + 1 }, () =>
            expect.objectContaining({
              data: {
                outcomes: [
                  expect.objectContaining({ status: "ACCEPTED" }),
                ],
                cursor: expect.any(String),
              },
            }),
          ),
        ),
      );

      const ledger = await context.starLedgerHandlers.ledger(
        new Request(
          `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
          { headers: { cookie: context.cookie } },
        ),
        context.householdId,
        context.childProfileId,
      );
      await expect(ledger.json()).resolves.toMatchObject({
        data: {
          childProfile: {
            availableStars: poolMaximum + 1,
            reservedStars: 0,
          },
          ledgerEntries: Array.from({ length: poolMaximum + 1 }, () => ({
            type: "STAR_AWARD",
            amount: 1,
          })),
        },
      });
    } finally {
      await pool.end();
    }
  });

  it("publishes the common command envelope and causal outcomes in OpenAPI", async () => {
    const contract = await openApi().json();
    const commandPath =
      contract.paths["/api/v1/households/{householdId}/commands"];

    expect(commandPath).toMatchObject({
      parameters: [
        {
          in: "path",
          name: "householdId",
          required: true,
          schema: { type: "string", format: "uuid" },
        },
      ],
      post: {
        summary: expect.stringContaining("Tentative Actions"),
        requestBody: {
          content: {
            "application/json": {
              schema: {
                properties: {
                  commands: {
                    items: {
                      oneOf: expect.arrayContaining([
                        {
                          type: "object",
                          additionalProperties: false,
                          required: [
                            "commandId",
                            "type",
                            "causalPredecessorIds",
                            "payload",
                          ],
                          properties: expect.objectContaining({
                            type: {
                              type: "string",
                              const: "STAR_AWARD",
                            },
                            payload: expect.objectContaining({
                              type: "object",
                              additionalProperties: false,
                              required: [
                                "childProfileId",
                                "amount",
                                "note",
                              ],
                            }),
                          }),
                        },
                      ]),
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: expect.stringContaining("outcomes"),
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["data"],
                  properties: {
                    data: {
                      type: "object",
                      required: ["outcomes", "cursor"],
                      properties: {
                        outcomes: {
                          type: "array",
                          items: {
                            oneOf: [
                              expect.objectContaining({
                                required: [
                                  "commandId",
                                  "status",
                                  "result",
                                ],
                                properties: expect.objectContaining({
                                  status: {
                                    type: "string",
                                    const: "ACCEPTED",
                                  },
                                }),
                              }),
                              expect.objectContaining({
                                required: [
                                  "commandId",
                                  "status",
                                  "error",
                                ],
                                properties: expect.objectContaining({
                                  status: {
                                    type: "string",
                                    const: "REJECTED",
                                  },
                                  error: expect.objectContaining({
                                    required: ["code", "message"],
                                  }),
                                }),
                              }),
                            ],
                          },
                        },
                        cursor: { type: "string" },
                      },
                    },
                  },
                },
              },
            },
          },
          "400": { description: expect.any(String) },
          "401": { description: expect.any(String) },
          "404": { description: expect.any(String) },
        },
      },
    });
    const commandVariants =
      commandPath.post.requestBody.content["application/json"].schema
        .properties.commands.items.oneOf;
    expect(commandVariants).toHaveLength(16);
    expect(
      commandVariants.map(
        (variant: {
          properties: { type: { const: string } };
        }) => variant.properties.type.const,
      ),
    ).toEqual([
      "CHILD_PROFILE_CREATE",
      "HOUSEHOLD_DELETE",
      "CHILD_PROFILE_ARCHIVE",
      "CHILD_PROFILE_RESTORE",
      "CATALOG_REWARD_CREATE",
      "CATALOG_REWARD_CHANGE_PRICE",
      "CATALOG_REWARD_REMOVE",
      "CATALOG_REWARD_SUSPEND",
      "STAR_AWARD",
      "REDEMPTION_CREATE",
      "REDEMPTION_FULFILL",
      "REDEMPTION_CANCEL",
      "PURCHASE_CONTRIBUTION",
      "CORRECTION",
      "ERROR_ACKNOWLEDGMENT",
      "BANK_DAY_COMPLETE",
    ]);
    expect(
      commandVariants.every(
        (variant: {
          additionalProperties?: boolean;
          properties: {
            payload: { additionalProperties?: boolean };
          };
        }) =>
          variant.additionalProperties === false &&
          variant.properties.payload.additionalProperties === false,
      ),
    ).toBe(true);
  });

  async function createContext(email: string, bankDay = "SATURDAY") {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const authHandlers = createAuthHandlers(auth);
    await authHandlers.requestCode(
      new Request("http://localhost/api/v1/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
    );
    const signIn = await authHandlers.signIn(
      new Request("http://localhost/api/v1/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: delivery.codeFor(email) }),
      }),
    );
    const cookie = signIn.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toBeDefined();

    const householdHandlers = createHouseholdHandlers(testDatabase.db, auth);
    const createdHousehold = await householdHandlers.create(
      new Request("http://localhost/api/v1/households", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: cookie!,
        },
        body: JSON.stringify({
          name: "Rivera Household",
          timeZone: "America/Los_Angeles",
          bankDay,
          currency: "USD",
          conversionRate: { stars: 3, minorUnits: 100 },
          awardWarningThreshold: 25,
        }),
      }),
    );
    const household = await createdHousehold.json();
    const householdId = household.data.household.id as string;

    const childHandlers = createChildProfileHandlers(testDatabase.db, auth);
    const createdChild = await childHandlers.create(
      new Request(
        `http://localhost/api/v1/households/${householdId}/child-profiles`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: cookie!,
          },
          body: JSON.stringify({ displayName: "Mia" }),
        },
      ),
      householdId,
    );
    const child = await createdChild.json();

    return {
      auth,
      cookie: cookie!,
      householdId,
      childProfileId: child.data.childProfile.id as string,
      handlers: createOfflineCommandHandlers(testDatabase.db, auth),
      starLedgerHandlers: createStarLedgerHandlers(testDatabase.db, auth),
    };
  }

  async function createReward(
    context: Awaited<ReturnType<typeof createContext>>,
    name: string,
    price: number,
  ) {
    const response = await createCatalogHandlers(
      testDatabase.db,
      context.auth,
    ).create(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/catalog`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: context.cookie,
          },
          body: JSON.stringify({ commandId: randomUUID(), name, price }),
        },
      ),
      context.householdId,
    );
    return (await response.json()).data.catalogReward as {
      id: string;
    };
  }
});

function commandRequest(
  context: { cookie: string; householdId: string },
  body: unknown,
) {
  return new Request(
    `http://localhost/api/v1/households/${context.householdId}/commands`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: context.cookie,
      },
      body: JSON.stringify(body),
    },
  );
}

function changesRequest(
  context: { cookie: string; householdId: string },
  cursor?: string,
) {
  const url = new URL(
    `http://localhost/api/v1/households/${context.householdId}/changes`,
  );
  if (cursor) {
    url.searchParams.set("cursor", cursor);
  }
  return new Request(url, { headers: { cookie: context.cookie } });
}

async function waitFor(
  condition: () => boolean | Promise<boolean>,
  timeoutMs = 2_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (!(await condition())) {
    if (Date.now() >= deadline) {
      throw new Error("Timed out waiting for the concurrency condition.");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}
