import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { createPurchaseContributionHandlers } from "@/server/purchase-contributions/http";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import { GET as openApi } from "@/app/api/openapi.json/route";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("Purchase Contribution REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("records a partial Purchase Contribution using the Household Conversion Rate", async () => {
    const context = await createContext("partial-contribution@example.com");
    await awardStars(context, 20);

    const response = await context.handlers.create(
      contributionRequest(context.cookie, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        itemDescription: "Art supplies",
        itemPriceMinorUnits: 1_000,
        starAmount: 12,
      }),
      context.householdId,
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        childProfile: {
          id: context.childProfileId,
          availableStars: 8,
          reservedStars: 0,
        },
        purchaseContribution: {
          itemDescription: "Art supplies",
          itemPriceMinorUnits: 1_000,
          starAmount: 12,
          currency: "USD",
          conversionRate: { stars: 3, minorUnits: 100 },
          roundedValueMinorUnits: 400,
          remainingPriceMinorUnits: 600,
        },
        ledgerEntry: {
          type: "PURCHASE_CONTRIBUTION",
          amount: -12,
        },
      },
    });
  });

  it("records a full Purchase Contribution without creating a pending Fulfillment", async () => {
    const context = await createContext("full-contribution@example.com");
    await awardStars(context, 3);

    const response = await createContribution(context, {
      itemDescription: "Book",
      itemPriceMinorUnits: 100,
      starAmount: 3,
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 0, reservedStars: 0 },
        purchaseContribution: {
          roundedValueMinorUnits: 100,
          remainingPriceMinorUnits: 0,
        },
      },
    });
  });

  it.each([
    {
      name: "zero Stars",
      body: {
        itemDescription: "Book",
        itemPriceMinorUnits: 100,
        starAmount: 0,
      },
    },
    {
      name: "fractional Stars",
      body: {
        itemDescription: "Book",
        itemPriceMinorUnits: 100,
        starAmount: 1.5,
      },
    },
    {
      name: "empty item",
      body: {
        itemDescription: " ",
        itemPriceMinorUnits: 100,
        starAmount: 1,
      },
    },
    {
      name: "zero item price",
      body: {
        itemDescription: "Book",
        itemPriceMinorUnits: 0,
        starAmount: 1,
      },
    },
  ])("rejects invalid input: $name", async ({ body }) => {
    const context = await createContext(`invalid-${randomUUID()}@example.com`);
    const response = await createContribution(context, body);
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "PURCHASE_CONTRIBUTION_INVALID" },
    });
  });

  it("rejects a Purchase Contribution when Available Stars are insufficient", async () => {
    const context = await createContext("insufficient-contribution@example.com");
    await awardStars(context, 2);

    const response = await createContribution(context, {
      itemDescription: "Book",
      itemPriceMinorUnits: 500,
      starAmount: 3,
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "INSUFFICIENT_AVAILABLE_STARS" },
    });
  });

  it("rejects converted value above the item price so no cash change is created", async () => {
    const context = await createContext("excessive-contribution@example.com");
    await awardStars(context, 6);

    const response = await createContribution(context, {
      itemDescription: "Book",
      itemPriceMinorUnits: 199,
      starAmount: 6,
    });

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "PURCHASE_CONTRIBUTION_EXCEEDS_ITEM_PRICE" },
    });
  });

  it("uses deterministic nearest-minor-unit rounding for an uneven exact ratio", async () => {
    const oneStar = await createContext("one-star-rounding@example.com");
    await awardStars(oneStar, 1);
    const roundedDown = await createContribution(oneStar, {
      itemDescription: "Pencil",
      itemPriceMinorUnits: 33,
      starAmount: 1,
    });
    await expect(roundedDown.json()).resolves.toMatchObject({
      data: {
        purchaseContribution: { roundedValueMinorUnits: 33 },
      },
    });

    const twoStars = await createContext("two-star-rounding@example.com");
    await awardStars(twoStars, 2);
    const roundedUp = await createContribution(twoStars, {
      itemDescription: "Notebook",
      itemPriceMinorUnits: 67,
      starAmount: 2,
    });
    await expect(roundedUp.json()).resolves.toMatchObject({
      data: {
        purchaseContribution: { roundedValueMinorUnits: 67 },
      },
    });
  });

  it("rounds an exact half-minor-unit boundary upward", async () => {
    const context = await createContext(
      "half-boundary@example.com",
      { stars: 8, minorUnits: 1 },
    );
    await awardStars(context, 4);

    const response = await createContribution(context, {
      itemDescription: "Sticker",
      itemPriceMinorUnits: 1,
      starAmount: 4,
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        purchaseContribution: { roundedValueMinorUnits: 1 },
      },
    });
  });

  it("records a mathematically valid contribution that rounds to zero minor units", async () => {
    const context = await createContext(
      "zero-rounding@example.com",
      { stars: 8, minorUnits: 1 },
    );
    await awardStars(context, 1);

    const response = await createContribution(context, {
      itemDescription: "Sticker",
      itemPriceMinorUnits: 1,
      starAmount: 1,
    });

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 0 },
        purchaseContribution: {
          roundedValueMinorUnits: 0,
          remainingPriceMinorUnits: 1,
        },
      },
    });
  });

  it("replays an offline retry with the same Command ID without consuming Stars twice", async () => {
    const context = await createContext("retry-contribution@example.com");
    await awardStars(context, 10);
    const commandId = randomUUID();
    const body = {
      commandId,
      childProfileId: context.childProfileId,
      itemDescription: "Art supplies",
      itemPriceMinorUnits: 500,
      starAmount: 6,
    };

    const first = await context.handlers.create(
      contributionRequest(context.cookie, body),
      context.householdId,
    );
    await awardStars(context, 5);
    const replay = await context.handlers.create(
      contributionRequest(context.cookie, body),
      context.householdId,
    );

    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(await first.json());

    const ledger = await context.starLedgerHandlers.ledger(
      new Request("http://localhost/ledger", {
        headers: { cookie: context.cookie },
      }),
      context.householdId,
      context.childProfileId,
    );
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 9 },
        ledgerEntries: [
          { type: "STAR_AWARD", amount: 5 },
          {
            type: "PURCHASE_CONTRIBUTION",
            amount: -6,
            purchaseContribution: {
              itemDescription: "Art supplies",
              itemPriceMinorUnits: 500,
              starAmount: 6,
              currency: "USD",
              conversionRate: { stars: 3, minorUnits: 100 },
              roundedValueMinorUnits: 200,
            },
          },
          { type: "STAR_AWARD", amount: 10 },
        ],
      },
    });
  });

  it("rejects a reused Command ID with different Purchase Contribution details", async () => {
    const context = await createContext("conflict-contribution@example.com");
    await awardStars(context, 10);
    const commandId = randomUUID();

    await context.handlers.create(
      contributionRequest(context.cookie, {
        commandId,
        childProfileId: context.childProfileId,
        itemDescription: "Book",
        itemPriceMinorUnits: 500,
        starAmount: 3,
      }),
      context.householdId,
    );
    const conflict = await context.handlers.create(
      contributionRequest(context.cookie, {
        commandId,
        childProfileId: context.childProfileId,
        itemDescription: "Different book",
        itemPriceMinorUnits: 500,
        starAmount: 3,
      }),
      context.householdId,
    );

    expect(conflict.status).toBe(409);
    await expect(conflict.json()).resolves.toMatchObject({
      error: { code: "COMMAND_ID_CONFLICT" },
    });
  });

  it("isolates Purchase Contributions by Household authorization", async () => {
    const owner = await createContext("contribution-owner@example.com");
    const other = await createContext("contribution-other@example.com");
    await awardStars(owner, 10);

    const response = await other.handlers.create(
      contributionRequest(other.cookie, {
        commandId: randomUUID(),
        childProfileId: owner.childProfileId,
        itemDescription: "Book",
        itemPriceMinorUnits: 500,
        starAmount: 3,
      }),
      owner.householdId,
    );

    expect(response.status).toBe(404);
  });

  it("documents the Purchase Contribution route", async () => {
    const contract = await openApi().json();
    expect(
      contract.paths[
        "/api/v1/households/{householdId}/purchase-contributions"
      ],
    ).toMatchObject({ post: { summary: expect.any(String) } });
  });

  type Context = Awaited<ReturnType<typeof createContext>>;

  async function createContext(
    email: string,
    conversionRate = { stars: 3, minorUnits: 100 },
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
    const householdResponse = await householdHandlers.create(
      new Request("http://localhost/api/v1/households", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          name: "Rivera Household",
          timeZone: "America/Los_Angeles",
          bankDay: "SATURDAY",
          currency: "USD",
          conversionRate,
          awardWarningThreshold: 25,
        }),
      }),
    );
    const householdId = (await householdResponse.json()).data.household
      .id as string;
    const childHandlers = createChildProfileHandlers(testDatabase.db, auth);
    const childResponse = await childHandlers.create(
      new Request("http://localhost/children", {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({ displayName: "Mia" }),
      }),
      householdId,
    );
    const childProfileId = (await childResponse.json()).data.childProfile
      .id as string;

    return {
      auth,
      cookie,
      householdId,
      childProfileId,
      handlers: createPurchaseContributionHandlers(testDatabase.db, auth),
      starLedgerHandlers: createStarLedgerHandlers(testDatabase.db, auth),
    };
  }

  async function awardStars(context: Context, amount: number) {
    await context.starLedgerHandlers.award(
      new Request("http://localhost/star-awards", {
        method: "POST",
        headers: { "content-type": "application/json", cookie: context.cookie },
        body: JSON.stringify({
          commandId: randomUUID(),
          childProfileId: context.childProfileId,
          amount,
          note: "Earned Stars",
        }),
      }),
      context.householdId,
    );
  }

  async function createContribution(
    context: Context,
    body: {
      itemDescription: string;
      itemPriceMinorUnits: number;
      starAmount: number;
    },
  ) {
    return context.handlers.create(
      contributionRequest(context.cookie, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        ...body,
      }),
      context.householdId,
    );
  }
});

function contributionRequest(cookie: string, body: unknown) {
  return new Request("http://localhost/purchase-contributions", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}
