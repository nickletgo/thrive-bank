import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { GET as openApi } from "@/app/api/openapi.json/route";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("Household REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("creates a Household and persists an exact Conversion Rate", async () => {
    const session = await signIn("household-owner@example.com");
    const handlers = createHouseholdHandlers(testDatabase.db, session.auth);

    const createResponse = await handlers.create(
      new Request("http://localhost:3000/api/v1/households", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: session.cookie,
        },
        body: JSON.stringify({
          name: "Rivera Household",
          timeZone: "America/Los_Angeles",
          bankDay: "SATURDAY",
          currency: "USD",
          conversionRate: {
            stars: 3,
            minorUnits: 100,
          },
          awardWarningThreshold: 25,
        }),
      }),
    );

    expect(createResponse.status).toBe(201);
    const created = await createResponse.json();
    expect(created).toMatchObject({
      data: {
        household: {
          id: expect.any(String),
          name: "Rivera Household",
          timeZone: "America/Los_Angeles",
          bankDay: "SATURDAY",
          currency: "USD",
          conversionRate: {
            stars: 3,
            minorUnits: 100,
          },
          awardWarningThreshold: 25,
          role: "OWNER",
        },
      },
    });

    const readResponse = await handlers.read(
      new Request(
        `http://localhost:3000/api/v1/households/${created.data.household.id}`,
        { headers: { cookie: session.cookie } },
      ),
      created.data.household.id,
    );

    expect(readResponse.status).toBe(200);
    await expect(readResponse.json()).resolves.toEqual(created);
  });

  it("reopens every configured Household for the signed-in Guardian", async () => {
    const session = await signIn("multi-household-owner@example.com");
    const handlers = createHouseholdHandlers(testDatabase.db, session.auth);

    for (const name of ["Rivera Household", "Cabin Household"]) {
      const response = await handlers.create(
        householdRequest(session.cookie, { name }),
      );
      expect(response.status).toBe(201);
    }

    const reopenedHandlers = createHouseholdHandlers(
      testDatabase.db,
      session.auth,
    );
    const response = await reopenedHandlers.list(
      new Request("http://localhost:3000/api/v1/households", {
        headers: { cookie: session.cookie },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        households: [
          { name: "Rivera Household", role: "OWNER" },
          { name: "Cabin Household", role: "OWNER" },
        ],
      },
    });
  });

  it("rejects changes to Household currency and Conversion Rate", async () => {
    const session = await signIn("immutable-rules-owner@example.com");
    const handlers = createHouseholdHandlers(testDatabase.db, session.auth);
    const created = await (
      await handlers.create(householdRequest(session.cookie))
    ).json();

    const response = await handlers.update(
      new Request(
        `http://localhost:3000/api/v1/households/${created.data.household.id}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            cookie: session.cookie,
          },
          body: JSON.stringify({
            currency: "EUR",
            conversionRate: { stars: 1, minorUnits: 50 },
          }),
        },
      ),
      created.data.household.id,
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "HOUSEHOLD_RATE_IMMUTABLE",
        message:
          "Household currency and Conversion Rate cannot change after setup.",
      },
    });
    const read = await handlers.read(
      new Request(
        `http://localhost:3000/api/v1/households/${created.data.household.id}`,
        { headers: { cookie: session.cookie } },
      ),
      created.data.household.id,
    );
    await expect(read.json()).resolves.toMatchObject({
      data: {
        household: {
          currency: "USD",
          conversionRate: { stars: 3, minorUnits: 100 },
        },
      },
    });
  });

  it("returns a validation error for malformed Household setup JSON", async () => {
    const session = await signIn("invalid-household-owner@example.com");
    const handlers = createHouseholdHandlers(testDatabase.db, session.auth);

    const response = await handlers.create(
      new Request("http://localhost:3000/api/v1/households", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: session.cookie,
        },
        body: "{",
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "HOUSEHOLD_INVALID",
        message: "Check the Household setup details and try again.",
      },
    });
  });

  it("accepts UTC as an IANA time zone", async () => {
    const session = await signIn("utc-household-owner@example.com");
    const handlers = createHouseholdHandlers(testDatabase.db, session.auth);
    const request = householdRequest(session.cookie);
    const body = await request.json();

    const response = await handlers.create(
      new Request(request.url, {
        method: "POST",
        headers: request.headers,
        body: JSON.stringify({ ...body, timeZone: "UTC" }),
      }),
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: { household: { timeZone: "UTC" } },
    });
  });

  it("publishes Household setup and read operations in OpenAPI", async () => {
    const contract = await openApi().json();

    expect(contract.paths).toMatchObject({
      "/api/v1/households": {
        get: { summary: expect.any(String) },
        post: { summary: expect.any(String) },
      },
      "/api/v1/households/{householdId}": {
        get: { summary: expect.any(String) },
        patch: { summary: expect.any(String) },
      },
    });
    expect(
      contract.components.schemas.ConversionRate,
    ).toMatchObject({
      properties: {
        stars: { type: "integer", minimum: 1 },
        minorUnits: { type: "integer", minimum: 1 },
      },
    });
  });

  it("rejects unauthenticated setup and isolates reads and writes by owner", async () => {
    const owner = await signIn("isolated-owner@example.com");
    const otherGuardian = await signIn("other-guardian@example.com");
    const ownerHandlers = createHouseholdHandlers(testDatabase.db, owner.auth);
    const otherHandlers = createHouseholdHandlers(
      testDatabase.db,
      otherGuardian.auth,
    );

    const unauthenticated = await ownerHandlers.create(
      householdRequest(""),
    );
    expect(unauthenticated.status).toBe(401);

    const created = await (
      await ownerHandlers.create(householdRequest(owner.cookie))
    ).json();
    const householdId = created.data.household.id;

    const read = await otherHandlers.read(
      new Request(`http://localhost:3000/api/v1/households/${householdId}`, {
        headers: { cookie: otherGuardian.cookie },
      }),
      householdId,
    );
    expect(read.status).toBe(404);

    const update = await otherHandlers.update(
      new Request(`http://localhost:3000/api/v1/households/${householdId}`, {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: otherGuardian.cookie,
        },
        body: JSON.stringify({ name: "Stolen Household" }),
      }),
      householdId,
    );
    expect(update.status).toBe(404);

    const list = await otherHandlers.list(
      new Request("http://localhost:3000/api/v1/households", {
        headers: { cookie: otherGuardian.cookie },
      }),
    );
    await expect(list.json()).resolves.toEqual({
      data: { households: [] },
    });
  });

  it("validates every foundational Household rule", async () => {
    const session = await signIn("validation-owner@example.com");
    const handlers = createHouseholdHandlers(testDatabase.db, session.auth);
    const validRequest = householdRequest(session.cookie);
    const validBody = await validRequest.json();
    const invalidBodies = [
      { ...validBody, name: " " },
      { ...validBody, timeZone: "Pacific/Not_A_Zone" },
      { ...validBody, bankDay: "FUNDAY" },
      { ...validBody, currency: "usd" },
      {
        ...validBody,
        conversionRate: { stars: 0, minorUnits: 100 },
      },
      {
        ...validBody,
        conversionRate: { stars: 3, minorUnits: 1.5 },
      },
      { ...validBody, awardWarningThreshold: 0 },
    ];

    for (const body of invalidBodies) {
      const response = await handlers.create(
        new Request("http://localhost:3000/api/v1/households", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: session.cookie,
          },
          body: JSON.stringify(body),
        }),
      );
      expect(response.status).toBe(400);
    }
  });

  it("updates mutable Household rules for its owner", async () => {
    const session = await signIn("mutable-rules-owner@example.com");
    const handlers = createHouseholdHandlers(testDatabase.db, session.auth);
    const created = await (
      await handlers.create(householdRequest(session.cookie))
    ).json();

    const response = await handlers.update(
      new Request(
        `http://localhost:3000/api/v1/households/${created.data.household.id}`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            cookie: session.cookie,
          },
          body: JSON.stringify({
            name: "Rivera Home",
            timeZone: "America/New_York",
            bankDay: "SUNDAY",
            awardWarningThreshold: 40,
          }),
        },
      ),
      created.data.household.id,
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        household: {
          name: "Rivera Home",
          timeZone: "America/New_York",
          bankDay: "SUNDAY",
          currency: "USD",
          conversionRate: { stars: 3, minorUnits: 100 },
          awardWarningThreshold: 40,
        },
      },
    });
  });

  async function signIn(email: string) {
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
    const cookie = response.headers.get("set-cookie")?.split(";")[0];
    expect(cookie).toBeDefined();

    return { auth, cookie: cookie! };
  }
});

function householdRequest(cookie: string, overrides: { name?: string } = {}) {
  return new Request("http://localhost:3000/api/v1/households", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      cookie,
    },
    body: JSON.stringify({
      name: overrides.name ?? "Rivera Household",
      timeZone: "America/Los_Angeles",
      bankDay: "SATURDAY",
      currency: "USD",
      conversionRate: {
        stars: 3,
        minorUnits: 100,
      },
      awardWarningThreshold: 25,
    }),
  });
}
