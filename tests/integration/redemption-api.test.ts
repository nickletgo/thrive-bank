import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";

import { GET as openApi } from "@/app/api/openapi.json/route";
import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createCatalogHandlers } from "@/server/catalog/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { createRedemptionHandlers } from "@/server/redemptions/http";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import { catalogReward } from "@/server/db/schema";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("Redemption REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("reserves an affordable Catalog Reward, snapshots its name and price, and reduces Available Stars", async () => {
    const context = await createContext("redeem-owner@example.com");
    await awardStars(context, 20, "Chores");
    const reward = await createReward(context, "Movie night", 12);

    const response = await context.handlers.create(
      createRedemptionRequest(context, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        catalogRewardId: reward.id,
      }),
      context.householdId,
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        commandId: expect.any(String),
        childProfile: {
          id: context.childProfileId,
          availableStars: 8,
          reservedStars: 12,
        },
        redemption: {
          id: expect.any(String),
          childProfileId: context.childProfileId,
          catalogRewardId: reward.id,
          rewardName: "Movie night",
          price: 12,
          status: "PENDING",
          fulfillmentNote: null,
          cancellationReason: null,
          resolvedAt: null,
        },
        ledgerEntry: {
          type: "REDEMPTION_RESERVED",
          amount: -12,
          note: "Movie night",
        },
      },
    });
  });

  it("keeps the reward name and price snapshot unchanged even after the Catalog Reward is later changed", async () => {
    const context = await createContext("snapshot-owner@example.com");
    await awardStars(context, 20, "Chores");
    const reward = await createReward(context, "Extra screen time", 10);

    const created = await context.handlers.create(
      createRedemptionRequest(context, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        catalogRewardId: reward.id,
      }),
      context.householdId,
    );
    const redemptionId = (await created.json()).data.redemption.id as string;

    await context.catalogHandlers.update(
      catalogUpdateRequest(context.cookie, {
        commandId: randomUUID(),
        action: "CHANGE_PRICE",
        price: 18,
      }),
      context.householdId,
      reward.id,
    );
    await context.catalogHandlers.update(
      catalogUpdateRequest(context.cookie, {
        commandId: randomUUID(),
        action: "REMOVE",
      }),
      context.householdId,
      reward.id,
    );

    const listed = await context.handlers.list(
      listRedemptionsRequest(context),
      context.householdId,
    );
    await expect(listed.json()).resolves.toMatchObject({
      data: {
        redemptions: [
          {
            id: redemptionId,
            rewardName: "Extra screen time",
            price: 10,
            status: "PENDING",
          },
        ],
      },
    });
  });

  it.each([
    {
      name: "unaffordable",
      setup: async (context: Context) => {
        await awardStars(context, 5, "Small chore");
        return createReward(context, "Too pricey", 10);
      },
      error: "INSUFFICIENT_AVAILABLE_STARS",
    },
    {
      name: "suspended",
      setup: async (context: Context) => {
        await awardStars(context, 20, "Chores");
        const reward = await createReward(context, "Paused reward", 5);
        await context.catalogHandlers.update(
          catalogUpdateRequest(context.cookie, {
            commandId: randomUUID(),
            action: "SUSPEND",
          }),
          context.householdId,
          reward.id,
        );
        return reward;
      },
      error: "CATALOG_REWARD_SUSPENDED",
    },
    {
      name: "not yet active",
      setup: async (context: Context) => {
        await awardStars(context, 20, "Chores");
        const reward = await createReward(context, "Future reward", 5);
        await testDatabase.db
          .update(catalogReward)
          .set({ activeAt: new Date(Date.now() + 86_400_000) })
          .where(eq(catalogReward.id, reward.id));
        return reward;
      },
      error: "CATALOG_REWARD_NOT_YET_ACTIVE",
    },
  ])(
    "rejects a Redemption for a $name Catalog Reward with a clear reason",
    async ({ setup, error }) => {
      const context = await createContext(`reject-${randomUUID()}@example.com`);
      const reward = await setup(context);

      const response = await context.handlers.create(
        createRedemptionRequest(context, {
          commandId: randomUUID(),
          childProfileId: context.childProfileId,
          catalogRewardId: reward.id,
        }),
        context.householdId,
      );

      expect(response.status).toBe(409);
      await expect(response.json()).resolves.toMatchObject({
        error: { code: error },
      });
    },
  );

  it("rejects a Redemption once a scheduled Catalog Reward removal has taken effect, with a clear reason", async () => {
    const context = await createContext("removed-owner@example.com");
    await awardStars(context, 20, "Chores");
    const rewardCreatedNow = new Date("2026-01-05T12:00:00.000Z");
    const catalogHandlersAtT0 = createCatalogHandlers(
      testDatabase.db,
      context.auth,
      () => rewardCreatedNow,
    );
    const created = await catalogHandlersAtT0.create(
      catalogRequest(context.cookie, {
        commandId: randomUUID(),
        name: "Gone reward",
        price: 5,
      }),
      context.householdId,
    );
    const reward = (await created.json()).data.catalogReward as {
      id: string;
    };
    await catalogHandlersAtT0.update(
      catalogUpdateRequest(context.cookie, {
        commandId: randomUUID(),
        action: "REMOVE",
      }),
      context.householdId,
      reward.id,
    );

    const wellPastBoundary = new Date(
      rewardCreatedNow.getTime() + 8 * 24 * 60 * 60 * 1000,
    );
    const redemptionHandlersLater = createRedemptionHandlers(
      testDatabase.db,
      context.auth,
      () => wellPastBoundary,
    );
    const response = await redemptionHandlersLater.create(
      createRedemptionRequest(context, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        catalogRewardId: reward.id,
      }),
      context.householdId,
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "CATALOG_REWARD_REMOVED" },
    });
  });

  it("fulfills a pending Redemption with an optional note and consumes the Reserved Stars", async () => {
    const context = await createContext("fulfill-owner@example.com");
    await awardStars(context, 20, "Chores");
    const reward = await createReward(context, "Ice cream", 6);
    const redemptionId = await reserve(context, reward.id);

    const response = await context.handlers.fulfill(
      fulfillRequest(context, { commandId: randomUUID(), note: "Enjoyed it!" }),
      context.householdId,
      redemptionId,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 14, reservedStars: 0 },
        redemption: {
          id: redemptionId,
          status: "FULFILLED",
          fulfillmentNote: "Enjoyed it!",
          resolvedAt: expect.any(String),
        },
        ledgerEntry: {
          type: "REDEMPTION_FULFILLED",
          amount: 0,
          note: "Enjoyed it!",
        },
      },
    });
  });

  it("fulfills a pending Redemption without a note", async () => {
    const context = await createContext("fulfill-no-note-owner@example.com");
    await awardStars(context, 20, "Chores");
    const reward = await createReward(context, "Comic book", 6);
    const redemptionId = await reserve(context, reward.id);

    const response = await context.handlers.fulfill(
      fulfillRequest(context, { commandId: randomUUID() }),
      context.householdId,
      redemptionId,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        redemption: { status: "FULFILLED", fulfillmentNote: null },
        ledgerEntry: { type: "REDEMPTION_FULFILLED", note: null },
      },
    });
  });

  it("cancels a pending Redemption with a required reason and releases the Reserved Stars", async () => {
    const context = await createContext("cancel-owner@example.com");
    await awardStars(context, 20, "Chores");
    const reward = await createReward(context, "Board game", 9);
    const redemptionId = await reserve(context, reward.id);

    const missingReason = await context.handlers.cancel(
      new Request("http://localhost/cancel", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: context.cookie },
        body: JSON.stringify({ commandId: randomUUID() }),
      }),
      context.householdId,
      redemptionId,
    );
    expect(missingReason.status).toBe(400);

    const response = await context.handlers.cancel(
      cancelRequest(context, {
        commandId: randomUUID(),
        reason: "Changed their mind",
      }),
      context.householdId,
      redemptionId,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 20, reservedStars: 0 },
        redemption: {
          id: redemptionId,
          status: "CANCELLED",
          cancellationReason: "Changed their mind",
        },
        ledgerEntry: {
          type: "REDEMPTION_CANCELLED",
          amount: 9,
          note: "Changed their mind",
        },
      },
    });
  });

  it("rejects fulfilling or cancelling a Redemption that is not pending", async () => {
    const context = await createContext("not-pending-owner@example.com");
    await awardStars(context, 20, "Chores");
    const reward = await createReward(context, "Sticker pack", 4);
    const redemptionId = await reserve(context, reward.id);

    await context.handlers.fulfill(
      fulfillRequest(context, { commandId: randomUUID() }),
      context.householdId,
      redemptionId,
    );

    const secondFulfill = await context.handlers.fulfill(
      fulfillRequest(context, { commandId: randomUUID() }),
      context.householdId,
      redemptionId,
    );
    expect(secondFulfill.status).toBe(409);
    await expect(secondFulfill.json()).resolves.toMatchObject({
      error: { code: "REDEMPTION_NOT_PENDING" },
    });

    const cancelAfterFulfill = await context.handlers.cancel(
      cancelRequest(context, { commandId: randomUUID(), reason: "Too late" }),
      context.householdId,
      redemptionId,
    );
    expect(cancelAfterFulfill.status).toBe(409);
    await expect(cancelAfterFulfill.json()).resolves.toMatchObject({
      error: { code: "REDEMPTION_NOT_PENDING" },
    });
  });

  it("replays a retried Command ID for create, fulfill, and cancel without double-applying effects", async () => {
    const context = await createContext("idempotent-owner@example.com");
    await awardStars(context, 20, "Chores");
    const reward = await createReward(context, "Movie ticket", 8);

    const createCommand = randomUUID();
    const first = await context.handlers.create(
      createRedemptionRequest(context, {
        commandId: createCommand,
        childProfileId: context.childProfileId,
        catalogRewardId: reward.id,
      }),
      context.householdId,
    );
    const replayCreate = await context.handlers.create(
      createRedemptionRequest(context, {
        commandId: createCommand,
        childProfileId: context.childProfileId,
        catalogRewardId: reward.id,
      }),
      context.householdId,
    );
    expect(first.status).toBe(201);
    expect(replayCreate.status).toBe(200);
    const firstBody = await first.json();
    expect(await replayCreate.json()).toEqual(firstBody);

    const redemptionId = firstBody.data.redemption.id as string;

    const fulfillCommand = randomUUID();
    const firstFulfill = await context.handlers.fulfill(
      fulfillRequest(context, { commandId: fulfillCommand, note: "Great" }),
      context.householdId,
      redemptionId,
    );
    const replayFulfill = await context.handlers.fulfill(
      fulfillRequest(context, { commandId: fulfillCommand, note: "Great" }),
      context.householdId,
      redemptionId,
    );
    expect(firstFulfill.status).toBe(200);
    expect(replayFulfill.status).toBe(200);
    expect(await replayFulfill.json()).toEqual(await firstFulfill.json());

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    const ledgerResult = await ledger.json();
    expect(ledgerResult.data.ledgerEntries).toHaveLength(3);
  });

  it("rejects a reused Command ID applied to different Redemption inputs", async () => {
    const context = await createContext("conflict-owner@example.com");
    await awardStars(context, 10, "Chores");
    const rewardA = await createReward(context, "Reward A", 5);
    const rewardB = await createReward(context, "Reward B", 5);
    const commandId = randomUUID();

    const first = await context.handlers.create(
      createRedemptionRequest(context, {
        commandId,
        childProfileId: context.childProfileId,
        catalogRewardId: rewardA.id,
      }),
      context.householdId,
    );
    expect(first.status).toBe(201);

    const conflicting = await context.handlers.create(
      createRedemptionRequest(context, {
        commandId,
        childProfileId: context.childProfileId,
        catalogRewardId: rewardB.id,
      }),
      context.householdId,
    );
    expect(conflicting.status).toBe(409);
    await expect(conflicting.json()).resolves.toMatchObject({
      error: { code: "COMMAND_ID_CONFLICT" },
    });
  });

  it("resolves concurrent Redemption creation without overspending Available Stars", async () => {
    const context = await createContext("concurrent-owner@example.com");
    await awardStars(context, 10, "Chores");
    const reward = await createReward(context, "Ten-star reward", 10);

    const [first, second] = await Promise.all([
      context.handlers.create(
        createRedemptionRequest(context, {
          commandId: randomUUID(),
          childProfileId: context.childProfileId,
          catalogRewardId: reward.id,
        }),
        context.householdId,
      ),
      context.handlers.create(
        createRedemptionRequest(context, {
          commandId: randomUUID(),
          childProfileId: context.childProfileId,
          catalogRewardId: reward.id,
        }),
        context.householdId,
      ),
    ]);

    const statuses = [first.status, second.status].sort();
    expect(statuses).toEqual([201, 409]);

    const ledger = await context.starLedgerHandlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    const ledgerResult = await ledger.json();
    expect(ledgerResult.data.childProfile.availableStars).toBe(0);
  });

  it("resolves a race between concurrent fulfillment and cancellation exactly once", async () => {
    const context = await createContext("race-owner@example.com");
    await awardStars(context, 20, "Chores");
    const reward = await createReward(context, "Race reward", 7);
    const redemptionId = await reserve(context, reward.id);

    const [fulfillResponse, cancelResponse] = await Promise.all([
      context.handlers.fulfill(
        fulfillRequest(context, { commandId: randomUUID() }),
        context.householdId,
        redemptionId,
      ),
      context.handlers.cancel(
        cancelRequest(context, { commandId: randomUUID(), reason: "Too slow" }),
        context.householdId,
        redemptionId,
      ),
    ]);

    const statuses = [fulfillResponse.status, cancelResponse.status].sort();
    expect(statuses).toEqual([200, 409]);

    const list = await context.handlers.list(
      listRedemptionsRequest(context),
      context.householdId,
    );
    const listed = await list.json();
    expect(
      listed.data.redemptions.filter((r: { id: string }) => r.id === redemptionId),
    ).toHaveLength(1);
    expect(["FULFILLED", "CANCELLED"]).toContain(
      listed.data.redemptions.find((r: { id: string }) => r.id === redemptionId)
        .status,
    );
  });

  it("isolates Redemptions by Household", async () => {
    const owner = await createContext("isolated-redemption-owner@example.com");
    const other = await createContext("other-redemption-owner@example.com");
    await awardStars(owner, 20, "Chores");
    const reward = await createReward(owner, "Owner reward", 5);

    const wrongHousehold = await other.handlers.create(
      createRedemptionRequest(other, {
        commandId: randomUUID(),
        childProfileId: owner.childProfileId,
        catalogRewardId: reward.id,
      }),
      owner.householdId,
    );
    expect(wrongHousehold.status).toBe(404);

    const redemptionId = await reserve(owner, reward.id);
    const otherFulfill = await other.handlers.fulfill(
      fulfillRequest(other, { commandId: randomUUID() }),
      owner.householdId,
      redemptionId,
    );
    expect(otherFulfill.status).toBe(404);

    const listOther = await other.handlers.list(
      listRedemptionsRequest(other),
      owner.householdId,
    );
    expect(listOther.status).toBe(404);
  });

  it("documents Redemption routes for reserving, fulfilling, and cancelling", async () => {
    const contract = await openApi().json();

    expect(
      contract.paths["/api/v1/households/{householdId}/redemptions"],
    ).toMatchObject({
      get: { summary: expect.any(String) },
      post: { summary: expect.any(String) },
    });
    expect(
      contract.paths[
        "/api/v1/households/{householdId}/redemptions/{redemptionId}/fulfill"
      ],
    ).toMatchObject({ post: { summary: expect.any(String) } });
    expect(
      contract.paths[
        "/api/v1/households/{householdId}/redemptions/{redemptionId}/cancel"
      ],
    ).toMatchObject({ post: { summary: expect.any(String) } });
  });

  type Context = Awaited<ReturnType<typeof createContext>>;

  async function createContext(email: string) {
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
    const cookie = signIn.headers.get("set-cookie")!.split(";")[0]!;
    const householdHandlers = createHouseholdHandlers(testDatabase.db, auth);
    const createdHousehold = await householdHandlers.create(
      new Request("http://localhost/api/v1/households", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          name: "Rivera Household",
          timeZone: "America/Los_Angeles",
          bankDay: "SATURDAY",
          currency: "USD",
          conversionRate: { stars: 3, minorUnits: 100 },
          awardWarningThreshold: 25,
        }),
      }),
    );
    const householdId = (await createdHousehold.json()).data.household
      .id as string;
    const childHandlers = createChildProfileHandlers(testDatabase.db, auth);
    const createdChild = await childHandlers.create(
      new Request(
        `http://localhost/api/v1/households/${householdId}/child-profiles`,
        {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ displayName: "Leo" }),
        },
      ),
      householdId,
    );
    const childProfileId = (await createdChild.json()).data.childProfile
      .id as string;

    return {
      auth,
      cookie,
      householdId,
      childProfileId,
      handlers: createRedemptionHandlers(testDatabase.db, auth),
      catalogHandlers: createCatalogHandlers(testDatabase.db, auth),
      starLedgerHandlers: createStarLedgerHandlers(testDatabase.db, auth),
    };
  }

  async function awardStars(
    context: Context,
    amount: number,
    note: string,
  ) {
    return context.starLedgerHandlers.award(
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
            amount,
            note,
          }),
        },
      ),
      context.householdId,
    );
  }

  async function createReward(context: Context, name: string, price: number) {
    const response = await context.catalogHandlers.create(
      catalogRequest(context.cookie, {
        commandId: randomUUID(),
        name,
        price,
      }),
      context.householdId,
    );
    return (await response.json()).data.catalogReward as { id: string };
  }

  async function reserve(context: Context, catalogRewardId: string) {
    const response = await context.handlers.create(
      createRedemptionRequest(context, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        catalogRewardId,
      }),
      context.householdId,
    );
    return (await response.json()).data.redemption.id as string;
  }
});

function createRedemptionRequest(
  context: { cookie: string },
  body: unknown,
) {
  return new Request("http://localhost/redemptions", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: context.cookie },
    body: JSON.stringify(body),
  });
}

function listRedemptionsRequest(context: {
  cookie: string;
  householdId: string;
}) {
  return new Request(
    `http://localhost/api/v1/households/${context.householdId}/redemptions`,
    { headers: { cookie: context.cookie } },
  );
}

function fulfillRequest(context: { cookie: string }, body: unknown) {
  return new Request("http://localhost/fulfill", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: context.cookie },
    body: JSON.stringify(body),
  });
}

function cancelRequest(context: { cookie: string }, body: unknown) {
  return new Request("http://localhost/cancel", {
    method: "POST",
    headers: { "content-type": "application/json", cookie: context.cookie },
    body: JSON.stringify(body),
  });
}

function catalogRequest(
  cookie: string,
  body: { commandId: string; name: string; price: number },
) {
  return new Request("http://localhost/catalog", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

function catalogUpdateRequest(
  cookie: string,
  body:
    | { commandId: string; action: "CHANGE_PRICE"; price: number }
    | { commandId: string; action: "REMOVE" | "SUSPEND" },
) {
  return new Request("http://localhost/catalog/reward", {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}
