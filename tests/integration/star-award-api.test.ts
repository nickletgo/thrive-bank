import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET as openApi } from "@/app/api/openapi.json/route";
import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("Star Award REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("accepts a valid award and exposes its attributed ledger entry and Available Stars", async () => {
    const context = await createContext("award-owner@example.com");
    const response = await context.handlers.award(
      awardRequest(context, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        amount: 7,
        note: "Helped with dinner",
      }),
      context.householdId,
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        commandId: expect.any(String),
        childProfile: {
          id: context.childProfileId,
          displayName: "Mia",
          availableStars: 7,
          reservedStars: 0,
        },
        ledgerEntry: {
          id: expect.any(String),
          type: "STAR_AWARD",
          amount: 7,
          note: "Helped with dinner",
          guardian: { id: expect.any(String), displayName: expect.any(String) },
          acceptedAt: expect.any(String),
        },
      },
    });

    const ledger = await context.handlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    expect(ledger.status).toBe(200);
    await expect(ledger.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 7, reservedStars: 0 },
        recentAwardNotes: ["Helped with dinner"],
        ledgerEntries: [
          {
            type: "STAR_AWARD",
            amount: 7,
            note: "Helped with dinner",
          },
        ],
      },
    });
  });

  it.each([
    { amount: 0, note: "Zero" },
    { amount: -1, note: "Negative" },
    { amount: 1.5, note: "Fractional" },
    { amount: 1, note: "" },
  ])("rejects invalid award input: %j", async (input) => {
    const context = await createContext(`invalid-${randomUUID()}@example.com`);
    const response = await context.handlers.award(
      awardRequest(context, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        ...input,
      }),
      context.householdId,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "STAR_AWARD_INVALID",
        message: "Enter a positive whole-star amount and a short note.",
      },
    });
  });

  it("requires an exact acknowledgment at and above the warning threshold", async () => {
    const context = await createContext("threshold-owner@example.com");

    for (const amount of [25, 26]) {
      const body = {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        amount,
        note: `Large award ${amount}`,
      };
      const missing = await context.handlers.award(
        awardRequest(context, body),
        context.householdId,
      );
      expect(missing.status).toBe(409);
      await expect(missing.json()).resolves.toMatchObject({
        error: { code: "AWARD_THRESHOLD_ACKNOWLEDGMENT_REQUIRED" },
      });

      const stale = await context.handlers.award(
        awardRequest(context, {
          ...body,
          thresholdAcknowledgment: {
            childProfileId: body.childProfileId,
            amount: amount + 1,
            note: body.note,
          },
        }),
        context.householdId,
      );
      expect(stale.status).toBe(409);

      const staleNote = await context.handlers.award(
        awardRequest(context, {
          ...body,
          thresholdAcknowledgment: {
            childProfileId: body.childProfileId,
            amount: body.amount,
            note: `${body.note} changed`,
          },
        }),
        context.householdId,
      );
      expect(staleNote.status).toBe(409);

      const staleChild = await context.handlers.award(
        awardRequest(context, {
          ...body,
          thresholdAcknowledgment: {
            childProfileId: randomUUID(),
            amount: body.amount,
            note: body.note,
          },
        }),
        context.householdId,
      );
      expect(staleChild.status).toBe(409);

      const accepted = await context.handlers.award(
        awardRequest(context, {
          ...body,
          thresholdAcknowledgment: {
            childProfileId: body.childProfileId,
            amount: body.amount,
            note: body.note,
          },
        }),
        context.householdId,
      );
      expect(accepted.status).toBe(201);
    }

    const below = await context.handlers.award(
      awardRequest(context, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        amount: 24,
        note: "Below threshold",
      }),
      context.householdId,
    );
    expect(below.status).toBe(201);
  });

  it("returns the original result for a retried Command ID without adding another award", async () => {
    const context = await createContext("retry-owner@example.com");
    const commandId = randomUUID();
    const body = {
      commandId,
      childProfileId: context.childProfileId,
      amount: 9,
      note: "Read independently",
    };

    const first = await context.handlers.award(
      awardRequest(context, body),
      context.householdId,
    );
    const retry = await context.handlers.award(
      awardRequest(context, body),
      context.householdId,
    );

    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(await first.json());

    const ledger = await context.handlers.ledger(
      ledgerRequest(context),
      context.householdId,
      context.childProfileId,
    );
    const result = await ledger.json();
    expect(result.data.childProfile.availableStars).toBe(9);
    expect(result.data.ledgerEntries).toHaveLength(1);
  });

  it("isolates awards by Household and rejects inactive Child Profiles", async () => {
    const owner = await createContext("isolated-award-owner@example.com");
    const other = await createContext("other-award-owner@example.com");

    const wrongHousehold = await other.handlers.award(
      awardRequest(other, {
        commandId: randomUUID(),
        childProfileId: owner.childProfileId,
        amount: 2,
        note: "Not permitted",
      }),
      owner.householdId,
    );
    expect(wrongHousehold.status).toBe(404);

    const wrongChild = await owner.handlers.award(
      awardRequest(owner, {
        commandId: randomUUID(),
        childProfileId: other.childProfileId,
        amount: 2,
        note: "Wrong Household",
      }),
      owner.householdId,
    );
    expect(wrongChild.status).toBe(404);
  });

  it("reads accepted Household changes incrementally with an opaque cursor", async () => {
    const context = await createContext("cursor-owner@example.com");
    await award(context, 3, "First note");

    const firstPage = await context.handlers.changes(
      changesRequest(context),
      context.householdId,
    );
    expect(firstPage.status).toBe(200);
    const firstResult = await firstPage.json();
    expect(firstResult.data.changes).toHaveLength(1);
    expect(firstResult.data.cursor).toEqual(expect.any(String));
    expect(firstResult.data.cursor).not.toMatch(/^\d+$/);

    await award(context, 4, "Second note");
    const secondPage = await context.handlers.changes(
      changesRequest(context, firstResult.data.cursor),
      context.householdId,
    );
    const secondResult = await secondPage.json();
    expect(secondResult.data.changes).toHaveLength(1);
    expect(secondResult.data.changes[0]).toMatchObject({
      type: "LEDGER_ENTRY_ACCEPTED",
      childProfileId: context.childProfileId,
      availableStars: 7,
    });

    const invalidCursor = await context.handlers.changes(
      changesRequest(context, "not-a-valid-cursor"),
      context.householdId,
    );
    expect(invalidCursor.status).toBe(400);
    await expect(invalidCursor.json()).resolves.toMatchObject({
      error: { code: "SYNC_CURSOR_INVALID" },
    });
  });

  it("documents Star Awards, ledger reads, and cursor synchronization", async () => {
    const contract = await openApi().json();

    expect(
      contract.paths["/api/v1/households/{householdId}/star-awards"],
    ).toMatchObject({ post: { summary: expect.any(String) } });
    expect(
      contract.paths[
        "/api/v1/households/{householdId}/child-profiles/{childProfileId}/ledger"
      ],
    ).toMatchObject({ get: { summary: expect.any(String) } });
    expect(
      contract.paths[
        "/api/v1/households/{householdId}/child-profiles/{childProfileId}/ledger"
      ],
    ).not.toHaveProperty("put");
    expect(
      contract.paths[
        "/api/v1/households/{householdId}/child-profiles/{childProfileId}/ledger"
      ],
    ).not.toHaveProperty("delete");
    expect(
      contract.paths["/api/v1/households/{householdId}/changes"],
    ).toMatchObject({ get: { summary: expect.any(String) } });
  });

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
          body: JSON.stringify({ displayName: "Mia" }),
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
      handlers: createStarLedgerHandlers(testDatabase.db, auth),
    };
  }
});

function awardRequest(
  context: { cookie: string; householdId: string },
  body: unknown,
) {
  return new Request(
    `http://localhost/api/v1/households/${context.householdId}/star-awards`,
    {
      method: "POST",
      headers: { "content-type": "application/json", cookie: context.cookie },
      body: JSON.stringify(body),
    },
  );
}

function ledgerRequest(context: {
  cookie: string;
  householdId: string;
  childProfileId: string;
}) {
  return new Request(
    `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
    { headers: { cookie: context.cookie } },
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

async function award(
  context: {
    cookie: string;
    householdId: string;
    childProfileId: string;
    handlers: ReturnType<typeof createStarLedgerHandlers>;
  },
  amount: number,
  note: string,
) {
  return context.handlers.award(
    awardRequest(context, {
      commandId: randomUUID(),
      childProfileId: context.childProfileId,
      amount,
      note,
    }),
    context.householdId,
  );
}
