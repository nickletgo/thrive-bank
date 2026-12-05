import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET as openApi } from "@/app/api/openapi.json/route";
import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createBankDayHandlers } from "@/server/bank-days/http";
import { createCatalogHandlers } from "@/server/catalog/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { createRedemptionHandlers } from "@/server/redemptions/http";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("Bank Day REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("reviews required sections and records a keep Stars choice without changing Stars", async () => {
    const now = new Date("2026-08-29T18:00:00.000Z");
    const context = await createContext("bank-day-keep@example.com", now);
    await awardStars(context, 15, "Helped with dinner");
    const reward = await createReward(context, "Movie night", 10);
    await context.catalogHandlers.update(
      jsonRequest(context.cookie, {
        commandId: randomUUID(),
        action: "CHANGE_PRICE",
        price: 12,
      }),
      context.householdId,
      reward.id,
    );

    const reviewResponse = await context.handlers.read(
      authenticatedRequest(context.cookie),
      context.householdId,
      context.childProfileId,
    );

    expect(reviewResponse.status).toBe(200);
    const review = await reviewResponse.json();
    expect(review.data.bankDay).toMatchObject({
      status: "DUE",
      childProfile: {
        id: context.childProfileId,
        displayName: "Mia",
        availableStars: 15,
        reservedStars: 0,
      },
      starAwards: [
        expect.objectContaining({
          amount: 15,
          note: "Helped with dinner",
        }),
      ],
      pendingRedemptions: [],
      upcomingCatalogChanges: [
        expect.objectContaining({
          rewardName: "Movie night",
          type: "PRICE_CHANGE",
          price: 12,
        }),
      ],
    });

    const completionResponse = await context.handlers.complete(
      jsonRequest(context.cookie, {
        commandId: randomUUID(),
        choice: "KEEP",
        acknowledgments: {
          starAwards: true,
          pendingRedemptions: true,
          balances: true,
          upcomingCatalogChanges: true,
        },
      }),
      context.householdId,
      context.childProfileId,
    );

    expect(completionResponse.status).toBe(201);
    await expect(completionResponse.json()).resolves.toMatchObject({
      data: {
        completion: {
          childProfileId: context.childProfileId,
          choice: "KEEP",
          scheduledFor: expect.any(String),
          completedAt: now.toISOString(),
        },
        childProfile: {
          availableStars: 15,
          reservedStars: 0,
          bankDayStatus: "NOT_DUE",
        },
      },
    });
  });

  it("marks a missed period overdue and one idempotent catch-up covers all activity since the prior completion", async () => {
    const now = new Date("2026-09-08T18:00:00.000Z");
    const context = await createContext("bank-day-catch-up@example.com", now);
    await awardStars(context, 4, "Set the table");
    await awardStars(context, 6, "Helped in the garden");

    const reviewResponse = await context.handlers.read(
      authenticatedRequest(context.cookie),
      context.householdId,
      context.childProfileId,
    );
    const review = await reviewResponse.json();
    expect(review.data.bankDay).toMatchObject({
      status: "OVERDUE",
      starAwards: [
        expect.objectContaining({ amount: 4 }),
        expect.objectContaining({ amount: 6 }),
      ],
    });

    const commandId = randomUUID();
    const command = {
      commandId,
      choice: "KEEP",
      acknowledgments: acknowledgedSections(),
    };
    const first = await context.handlers.complete(
      jsonRequest(context.cookie, command),
      context.householdId,
      context.childProfileId,
    );
    const firstBody = await first.json();
    await awardStars(context, 3, "Later award");
    const replay = await context.handlers.complete(
      jsonRequest(context.cookie, command),
      context.householdId,
      context.childProfileId,
    );

    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(firstBody);

    const after = await context.handlers.read(
      authenticatedRequest(context.cookie),
      context.householdId,
      context.childProfileId,
    );
    await expect(after.json()).resolves.toMatchObject({
      data: {
        bankDay: {
          status: "NOT_DUE",
          starAwards: [],
          lastCompletedAt: now.toISOString(),
        },
      },
    });
  });

  it("serializes conflicting completion commands for one Child Profile and scheduled boundary", async () => {
      const now = new Date("2026-08-29T18:00:00.000Z");
      const context = await createContext("bank-day-concurrent@example.com", now);
      const command = () => ({
        commandId: randomUUID(),
        choice: "KEEP" as const,
        acknowledgments: acknowledgedSections(),
      });

      const [first, second] = await Promise.all([
        context.handlers.complete(
          jsonRequest(context.cookie, command()),
          context.householdId,
          context.childProfileId,
        ),
        context.handlers.complete(
          jsonRequest(context.cookie, command()),
          context.householdId,
          context.childProfileId,
        ),
      ]);

      expect([first.status, second.status].sort()).toEqual([201, 409]);
  });

  it("keeps review ranges and due status independent for each Child Profile", async () => {
      const now = new Date("2026-08-29T18:00:00.000Z");
      const context = await createContext("bank-day-per-child@example.com", now);
      const secondChildResponse = await context.childHandlers.create(
        jsonRequest(context.cookie, { displayName: "Leo" }),
        context.householdId,
      );
      const secondChildId = (await secondChildResponse.json()).data.childProfile
        .id as string;
      await awardStars(context, 5, "Mia helped");
      await context.starLedgerHandlers.award(
        jsonRequest(context.cookie, {
          commandId: randomUUID(),
          childProfileId: secondChildId,
          amount: 7,
          note: "Leo helped",
        }),
        context.householdId,
      );

      await context.handlers.complete(
        jsonRequest(context.cookie, {
          commandId: randomUUID(),
          choice: "KEEP",
          acknowledgments: acknowledgedSections(),
        }),
        context.householdId,
        context.childProfileId,
      );

      const secondReview = await context.handlers.read(
        authenticatedRequest(context.cookie),
        context.householdId,
        secondChildId,
      );
      await expect(secondReview.json()).resolves.toMatchObject({
        data: {
          bankDay: {
            status: "DUE",
            childProfile: { id: secondChildId, availableStars: 7 },
            starAwards: [
              expect.objectContaining({ amount: 7, note: "Leo helped" }),
            ],
          },
        },
      });
  });

  it("changes from not due to due at the Household Bank Day boundary", async () => {
      const context = await createContext(
        "bank-day-boundary@example.com",
        new Date("2026-08-29T07:00:00.000Z"),
        new Date("2026-08-28T07:00:00.000Z"),
      );
      const beforeHandlers = createBankDayHandlers(
        testDatabase.db,
        context.auth,
        () => new Date("2026-08-29T06:59:59.999Z"),
      );
      const atBoundaryHandlers = createBankDayHandlers(
        testDatabase.db,
        context.auth,
        () => new Date("2026-08-29T07:00:00.000Z"),
      );

      const before = await beforeHandlers.read(
        authenticatedRequest(context.cookie),
        context.householdId,
        context.childProfileId,
      );
      const atBoundary = await atBoundaryHandlers.read(
        authenticatedRequest(context.cookie),
        context.householdId,
        context.childProfileId,
      );

      expect((await before.json()).data.bankDay.status).toBe("NOT_DUE");
      expect((await atBoundary.json()).data.bankDay.status).toBe("DUE");
  });

  it("records a redeem choice only after the standard Redemption flow creates a child-specific Redemption", async () => {
    const now = new Date("2026-08-29T18:00:00.000Z");
    const context = await createContext("bank-day-redeem@example.com", now);
    await awardStars(context, 20, "Weekly contributions");
    const reward = await createReward(context, "Choose dessert", 8);
    const redemption = await reserve(context, reward.id);

    const response = await context.handlers.complete(
      jsonRequest(context.cookie, {
        commandId: randomUUID(),
        choice: "REDEEM",
        redemptionId: redemption.id,
        acknowledgments: acknowledgedSections(),
      }),
      context.householdId,
      context.childProfileId,
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        completion: {
          choice: "REDEEM",
          redemptionId: redemption.id,
        },
        childProfile: {
          availableStars: 12,
          reservedStars: 8,
          bankDayStatus: "NOT_DUE",
        },
      },
    });
  });

  it("requires every review acknowledgment and protects Bank Day records by Household authorization", async () => {
    const now = new Date("2026-08-29T18:00:00.000Z");
    const owner = await createContext("bank-day-owner@example.com", now);
    const other = await createContext("bank-day-other@example.com", now);

    const incomplete = await owner.handlers.complete(
      jsonRequest(owner.cookie, {
        commandId: randomUUID(),
        choice: "KEEP",
        acknowledgments: {
          ...acknowledgedSections(),
          balances: false,
        },
      }),
      owner.householdId,
      owner.childProfileId,
    );
    expect(incomplete.status).toBe(400);

    const unauthorized = await other.handlers.read(
      authenticatedRequest(other.cookie),
      owner.householdId,
      owner.childProfileId,
    );
    expect(unauthorized.status).toBe(404);
  });

  it("documents the Bank Day review and completion route", async () => {
    const contract = await openApi().json();
    expect(
      contract.paths[
        "/api/v1/households/{householdId}/bank-days/{childProfileId}"
      ],
    ).toMatchObject({
      get: { summary: expect.any(String) },
      post: { summary: expect.any(String) },
    });
  });

  type Context = Awaited<ReturnType<typeof createContext>>;

  async function createContext(
    email: string,
    now: Date,
    childCreatedAt = new Date(now.getTime() - 14 * 86_400_000),
  ) {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const authHandlers = createAuthHandlers(auth);
    await authHandlers.requestCode(
      jsonRequest("", { email }, "http://localhost/api/v1/auth/code"),
    );
    const signIn = await authHandlers.signIn(
      jsonRequest(
        "",
        { email, code: delivery.codeFor(email) },
        "http://localhost/api/v1/auth/session",
      ),
    );
    const cookie = signIn.headers.get("set-cookie")!.split(";")[0]!;
    const householdHandlers = createHouseholdHandlers(testDatabase.db, auth);
    const createdHousehold = await householdHandlers.create(
      jsonRequest(cookie, {
        name: "Rivera Household",
        timeZone: "America/Los_Angeles",
        bankDay: "SATURDAY",
        currency: "USD",
        conversionRate: { stars: 3, minorUnits: 100 },
        awardWarningThreshold: 25,
      }),
    );
    const householdId = (await createdHousehold.json()).data.household
      .id as string;
    const childHandlers = createChildProfileHandlers(
      testDatabase.db,
      auth,
      () => childCreatedAt,
    );
    const createdChild = await childHandlers.create(
      jsonRequest(cookie, { displayName: "Mia" }),
      householdId,
    );
    const childProfileId = (await createdChild.json()).data.childProfile
      .id as string;

    return {
      auth,
      cookie,
      householdId,
      childProfileId,
      handlers: createBankDayHandlers(testDatabase.db, auth, () => now),
      childHandlers,
      catalogHandlers: createCatalogHandlers(testDatabase.db, auth, () => now),
      redemptionHandlers: createRedemptionHandlers(
        testDatabase.db,
        auth,
        () => now,
      ),
      starLedgerHandlers: createStarLedgerHandlers(
        testDatabase.db,
        auth,
        () => now,
      ),
    };
  }

  async function awardStars(
    context: Context,
    amount: number,
    note: string,
  ) {
    return context.starLedgerHandlers.award(
      jsonRequest(context.cookie, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        amount,
        note,
      }),
      context.householdId,
    );
  }

  async function createReward(context: Context, name: string, price: number) {
    const response = await context.catalogHandlers.create(
      jsonRequest(context.cookie, {
        commandId: randomUUID(),
        name,
        price,
      }),
      context.householdId,
    );
    return (await response.json()).data.catalogReward as { id: string };
  }

  async function reserve(context: Context, catalogRewardId: string) {
    const response = await context.redemptionHandlers.create(
      jsonRequest(context.cookie, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        catalogRewardId,
      }),
      context.householdId,
    );
    return (await response.json()).data.redemption as { id: string };
  }
});

function acknowledgedSections() {
  return {
    starAwards: true,
    pendingRedemptions: true,
    balances: true,
    upcomingCatalogChanges: true,
  } as const;
}

function authenticatedRequest(cookie: string) {
  return new Request("http://localhost/bank-day", {
    headers: { cookie },
  });
}

function jsonRequest(cookie: string, body: unknown, url = "http://localhost/action") {
  return new Request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body),
  });
}
