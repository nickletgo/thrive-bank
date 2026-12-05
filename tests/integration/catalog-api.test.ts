import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { GET as openApi } from "@/app/api/openapi.json/route";
import { createCatalogHandlers } from "@/server/catalog/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("Catalog REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("creates and lists active Catalog Rewards with positive whole-star prices", async () => {
    const owner = await createOwner("catalog-create@example.com");
    const householdId = await createHousehold(owner, {
      timeZone: "America/Los_Angeles",
      bankDay: "SATURDAY",
    });
    const handlers = createCatalogHandlers(testDatabase.db, owner.auth);

    const invalidPrices = [0, -1, 1.5];
    for (const price of invalidPrices) {
      const response = await handlers.create(
        catalogRequest(owner.cookie, {
          commandId: randomUUID(),
          name: "Choose dessert",
          price,
        }),
        householdId,
      );
      expect(response.status).toBe(400);
    }

    const created = await handlers.create(
      catalogRequest(owner.cookie, {
        commandId: randomUUID(),
        name: "Choose dessert",
        price: 12,
      }),
      householdId,
    );

    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toMatchObject({
      data: {
        catalogReward: {
          id: expect.any(String),
          name: "Choose dessert",
          currentPrice: 12,
          status: "ACTIVE",
          upcomingChange: null,
        },
      },
    });

    const listed = await handlers.list(
      new Request(`http://localhost/api/v1/households/${householdId}/catalog`, {
        headers: { cookie: owner.cookie },
      }),
      householdId,
    );
    await expect(listed.json()).resolves.toMatchObject({
      data: {
        catalogRewards: [
          {
            name: "Choose dessert",
            currentPrice: 12,
            status: "ACTIVE",
            upcomingChange: null,
          },
        ],
      },
    });
  });

  it("announces price changes and removals until the next scheduled Earning Period", async () => {
    let now = new Date("2026-08-20T18:00:00.000Z");
    const owner = await createOwner("catalog-schedule@example.com");
    const householdId = await createHousehold(owner, {
      timeZone: "America/Los_Angeles",
      bankDay: "SATURDAY",
    });
    const handlers = createCatalogHandlers(
      testDatabase.db,
      owner.auth,
      () => now,
    );
    const reward = await createReward(handlers, owner.cookie, householdId, {
      name: "Choose dessert",
      price: 12,
    });

    const scheduled = await handlers.update(
      catalogUpdateRequest(owner.cookie, {
        commandId: randomUUID(),
        action: "CHANGE_PRICE",
        price: 18,
      }),
      householdId,
      reward.id,
    );

    expect(scheduled.status).toBe(200);
    await expect(scheduled.json()).resolves.toMatchObject({
      data: {
        catalogReward: {
          currentPrice: 12,
          status: "ACTIVE",
          upcomingChange: {
            type: "PRICE_CHANGE",
            price: 18,
            effectiveAt: "2026-08-22T07:00:00.000Z",
          },
        },
      },
    });

    now = new Date("2026-08-22T07:00:00.000Z");
    const effective = await listRewards(
      handlers,
      owner.cookie,
      householdId,
    );
    expect(effective).toMatchObject([
      {
        currentPrice: 18,
        status: "ACTIVE",
        upcomingChange: null,
      },
    ]);

    const removal = await handlers.update(
      catalogUpdateRequest(owner.cookie, {
        commandId: randomUUID(),
        action: "REMOVE",
      }),
      householdId,
      reward.id,
    );
    expect(removal.status).toBe(200);
    await expect(removal.json()).resolves.toMatchObject({
      data: {
        catalogReward: {
          status: "ACTIVE",
          upcomingChange: {
            type: "REMOVAL",
            effectiveAt: "2026-08-29T07:00:00.000Z",
          },
        },
      },
    });

    now = new Date("2026-08-29T07:00:00.000Z");
    await expect(
      listRewards(handlers, owner.cookie, householdId),
    ).resolves.toMatchObject([
      {
        currentPrice: 18,
        status: "REMOVED",
        upcomingChange: null,
      },
    ]);
  });

  it("uses Household time zones across daylight-saving boundaries without Bank Day completion", async () => {
    const cases = [
      {
        email: "spring-catalog@example.com",
        now: "2026-03-08T04:00:00.000Z",
        expected: "2026-03-14T07:00:00.000Z",
      },
      {
        email: "fall-catalog@example.com",
        now: "2026-10-31T18:00:00.000Z",
        expected: "2026-11-07T08:00:00.000Z",
      },
    ];

    for (const testCase of cases) {
      const owner = await createOwner(testCase.email);
      const householdId = await createHousehold(owner, {
        timeZone: "America/Los_Angeles",
        bankDay: "SATURDAY",
      });
      const handlers = createCatalogHandlers(
        testDatabase.db,
        owner.auth,
        () => new Date(testCase.now),
      );
      const reward = await createReward(handlers, owner.cookie, householdId, {
        name: "Family activity",
        price: 20,
      });

      const response = await handlers.update(
        catalogUpdateRequest(owner.cookie, {
          commandId: randomUUID(),
          action: "CHANGE_PRICE",
          price: 25,
        }),
        householdId,
        reward.id,
      );

      await expect(response.json()).resolves.toMatchObject({
        data: {
          catalogReward: {
            upcomingChange: { effectiveAt: testCase.expected },
          },
        },
      });
    }
  });

  it("suspends immediately, preserves scheduled state, and replays Command IDs once", async () => {
    const owner = await createOwner("catalog-suspend@example.com");
    const householdId = await createHousehold(owner, {
      timeZone: "UTC",
      bankDay: "MONDAY",
    });
    const handlers = createCatalogHandlers(
      testDatabase.db,
      owner.auth,
      () => new Date("2026-08-22T12:00:00.000Z"),
    );
    const createCommand = randomUUID();
    const input = {
      commandId: createCommand,
      name: "Pick the movie",
      price: 15,
    };

    const first = await handlers.create(
      catalogRequest(owner.cookie, input),
      householdId,
    );
    const replay = await handlers.create(
      catalogRequest(owner.cookie, input),
      householdId,
    );
    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    const reward = (await replay.json()).data.catalogReward;

    await handlers.update(
      catalogUpdateRequest(owner.cookie, {
        commandId: randomUUID(),
        action: "CHANGE_PRICE",
        price: 19,
      }),
      householdId,
      reward.id,
    );
    const suspendCommand = randomUUID();
    const suspension = {
      commandId: suspendCommand,
      action: "SUSPEND" as const,
    };
    const suspended = await handlers.update(
      catalogUpdateRequest(owner.cookie, suspension),
      householdId,
      reward.id,
    );
    const suspendedReplay = await handlers.update(
      catalogUpdateRequest(owner.cookie, suspension),
      householdId,
      reward.id,
    );

    expect(suspended.status).toBe(200);
    expect(suspendedReplay.status).toBe(200);
    await expect(suspendedReplay.json()).resolves.toMatchObject({
      data: {
        catalogReward: {
          status: "SUSPENDED",
          currentPrice: 15,
          upcomingChange: {
            type: "PRICE_CHANGE",
            price: 19,
          },
        },
      },
    });
  });

  it("returns one outcome for concurrent retries of the same Catalog command", async () => {
    const owner = await createOwner("catalog-concurrent@example.com");
    const householdId = await createHousehold(owner, {
      timeZone: "UTC",
      bankDay: "MONDAY",
    });
    const handlers = createCatalogHandlers(testDatabase.db, owner.auth);
    const command = {
      commandId: randomUUID(),
      name: "Choose the music",
      price: 10,
    };

    const responses = await Promise.all(
      Array.from({ length: 4 }, () =>
        handlers.create(
          catalogRequest(owner.cookie, command),
          householdId,
        ),
      ),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 200, 200, 201,
    ]);
    const rewardIds = await Promise.all(
      responses.map(async (response) => {
        const result = await response.json();
        return result.data.catalogReward.id as string;
      }),
    );
    expect(new Set(rewardIds)).toHaveLength(1);
  });

  it("isolates Catalog reads and writes by Household Owner", async () => {
    const owner = await createOwner("catalog-owner@example.com");
    const other = await createOwner("catalog-other@example.com");
    const householdId = await createHousehold(owner, {
      timeZone: "UTC",
      bankDay: "MONDAY",
    });
    const ownerHandlers = createCatalogHandlers(testDatabase.db, owner.auth);
    const otherHandlers = createCatalogHandlers(testDatabase.db, other.auth);
    const reward = await createReward(
      ownerHandlers,
      owner.cookie,
      householdId,
      { name: "Choose breakfast", price: 8 },
    );

    const list = await otherHandlers.list(
      new Request(`http://localhost/api/v1/households/${householdId}/catalog`, {
        headers: { cookie: other.cookie },
      }),
      householdId,
    );
    expect(list.status).toBe(404);

    const update = await otherHandlers.update(
      catalogUpdateRequest(other.cookie, {
        commandId: randomUUID(),
        action: "SUSPEND",
      }),
      householdId,
      reward.id,
    );
    expect(update.status).toBe(404);
  });

  it("publishes Catalog lifecycle operations in OpenAPI", async () => {
    const contract = await openApi().json();

    expect(contract.paths).toMatchObject({
      "/api/v1/households/{householdId}/catalog": {
        get: { summary: expect.any(String) },
        post: { summary: expect.any(String) },
      },
      "/api/v1/households/{householdId}/catalog/{rewardId}": {
        patch: { summary: expect.any(String) },
      },
    });
    expect(contract.components.schemas.CatalogReward).toMatchObject({
      properties: {
        currentPrice: { type: "integer", minimum: 1 },
        status: { enum: ["ACTIVE", "SUSPENDED", "REMOVED"] },
        upcomingChange: expect.any(Object),
      },
    });
  });

  async function createOwner(email: string) {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const authHandlers = createAuthHandlers(auth);
    await authHandlers.requestCode(
      new Request("http://localhost:3000/api/v1/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
    );
    const response = await authHandlers.signIn(
      new Request("http://localhost:3000/api/v1/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: delivery.codeFor(email) }),
      }),
    );
    return {
      auth,
      cookie: response.headers.get("set-cookie")!.split(";")[0]!,
    };
  }

  async function createHousehold(
    owner: Awaited<ReturnType<typeof createOwner>>,
    rules: { timeZone: string; bankDay: string },
  ) {
    const handlers = createHouseholdHandlers(testDatabase.db, owner.auth);
    const response = await handlers.create(
      new Request("http://localhost/api/v1/households", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: owner.cookie,
        },
        body: JSON.stringify({
          name: "Rivera Household",
          timeZone: rules.timeZone,
          bankDay: rules.bankDay,
          currency: "USD",
          conversionRate: { stars: 3, minorUnits: 100 },
          awardWarningThreshold: 25,
        }),
      }),
    );
    return (await response.json()).data.household.id as string;
  }
});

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

async function createReward(
  handlers: ReturnType<typeof createCatalogHandlers>,
  cookie: string,
  householdId: string,
  reward: { name: string; price: number },
) {
  const response = await handlers.create(
    catalogRequest(cookie, { ...reward, commandId: randomUUID() }),
    householdId,
  );
  return (await response.json()).data.catalogReward as { id: string };
}

async function listRewards(
  handlers: ReturnType<typeof createCatalogHandlers>,
  cookie: string,
  householdId: string,
) {
  const response = await handlers.list(
    new Request(`http://localhost/catalog`, {
      headers: { cookie },
    }),
    householdId,
  );
  return (await response.json()).data.catalogRewards;
}
