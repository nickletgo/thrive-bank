import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { GET as openApi } from "@/app/api/openapi.json/route";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("Child Profile REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("creates a minimal Child Profile with an empty Star position", async () => {
    const session = await signIn("child-profile-owner@example.com");
    const householdId = await createHousehold(session);
    const handlers = createChildProfileHandlers(
      testDatabase.db, session.auth, () => new Date("2026-09-21T19:00:00Z"),
    );

    const response = await handlers.create(
      childProfileRequest(session.cookie, householdId, {
        displayName: "Mia",
      }),
      householdId,
    );

    expect(response.status).toBe(201);
    const result = await response.json();
    expect(result).toEqual({
      data: {
        childProfile: {
          id: expect.any(String),
          displayName: "Mia",
          archivedAt: null,
          availableStars: 0,
          reservedStars: 0,
          bankDayStatus: "NOT_DUE",
          createdAt: expect.any(String),
          updatedAt: expect.any(String),
        },
      },
    });
    expect(JSON.stringify(result)).not.toMatch(
      /age|birthday|photo|email|legalName|credential/i,
    );
  });

  it.each([
    { now: "2026-09-19T19:00:00Z", status: "DUE" },
    { now: "2026-09-21T19:00:00Z", status: "NOT_DUE" },
  ])("returns $status immediately when creating a Child Profile at $now", async ({ now, status }) => {
    const session = await signIn(`child-bank-day-${status.toLowerCase()}@example.com`);
    const householdId = await createHousehold(session);
    const handlers = createChildProfileHandlers(
      testDatabase.db, session.auth, () => new Date(now),
    );
    const response = await handlers.create(
      childProfileRequest(session.cookie, householdId, { displayName: "Mia" }),
      householdId,
    );
    expect(response.status).toBe(201);
    expect((await response.json()).data.childProfile.bankDayStatus).toBe(status);
  });

  it("normalizes whitespace and rejects the same case-insensitive name within one Household", async () => {
    const session = await signIn("normalized-child-owner@example.com");
    const householdId = await createHousehold(session);
    const handlers = createChildProfileHandlers(testDatabase.db, session.auth);

    const created = await handlers.create(
      childProfileRequest(session.cookie, householdId, {
        displayName: "  Mia   Rose  ",
      }),
      householdId,
    );
    expect(created.status).toBe(201);
    await expect(created.json()).resolves.toMatchObject({
      data: { childProfile: { displayName: "Mia Rose" } },
    });

    const duplicate = await handlers.create(
      childProfileRequest(session.cookie, householdId, {
        displayName: "mia rose",
      }),
      householdId,
    );
    expect(duplicate.status).toBe(409);
    await expect(duplicate.json()).resolves.toEqual({
      error: {
        code: "CHILD_PROFILE_NAME_EXISTS",
        message: "Use a different display name in this Household.",
      },
    });
  });

  it("allows the same normalized display name in a different Household", async () => {
    const session = await signIn("two-household-child-owner@example.com");
    const firstHouseholdId = await createHousehold(session, "Home Household");
    const secondHouseholdId = await createHousehold(
      session,
      "Cabin Household",
    );
    const handlers = createChildProfileHandlers(testDatabase.db, session.auth);

    for (const householdId of [firstHouseholdId, secondHouseholdId]) {
      const response = await handlers.create(
        childProfileRequest(session.cookie, householdId, {
          displayName: "Mia",
        }),
        householdId,
      );
      expect(response.status).toBe(201);
    }
  });

  it("rejects child identity and credential fields", async () => {
    const session = await signIn("minimal-child-owner@example.com");
    const householdId = await createHousehold(session);
    const handlers = createChildProfileHandlers(testDatabase.db, session.auth);

    for (const field of [
      "age",
      "birthday",
      "photo",
      "email",
      "legalName",
      "credential",
    ]) {
      const response = await handlers.create(
        childProfileRequest(session.cookie, householdId, {
          displayName: "Mia",
          [field]: "not allowed",
        }),
        householdId,
      );
      expect(response.status).toBe(400);
    }
  });

  it("isolates Child Profile reads and creation by Household owner", async () => {
    const owner = await signIn("isolated-child-owner@example.com");
    const otherGuardian = await signIn("other-child-owner@example.com");
    const householdId = await createHousehold(owner);
    const ownerHandlers = createChildProfileHandlers(
      testDatabase.db,
      owner.auth,
    );
    const otherHandlers = createChildProfileHandlers(
      testDatabase.db,
      otherGuardian.auth,
    );

    await ownerHandlers.create(
      childProfileRequest(owner.cookie, householdId, {
        displayName: "Mia",
      }),
      householdId,
    );

    const ownerList = await ownerHandlers.list(
      new Request(
        `http://localhost:3000/api/v1/households/${householdId}/child-profiles`,
        { headers: { cookie: owner.cookie } },
      ),
      householdId,
    );
    expect(ownerList.status).toBe(200);
    await expect(ownerList.json()).resolves.toMatchObject({
      data: { childProfiles: [{ displayName: "Mia" }] },
    });

    const isolatedList = await otherHandlers.list(
      new Request(
        `http://localhost:3000/api/v1/households/${householdId}/child-profiles`,
        { headers: { cookie: otherGuardian.cookie } },
      ),
      householdId,
    );
    expect(isolatedList.status).toBe(404);

    const isolatedCreate = await otherHandlers.create(
      childProfileRequest(otherGuardian.cookie, householdId, {
        displayName: "Leo",
      }),
      householdId,
    );
    expect(isolatedCreate.status).toBe(404);
  });

  it("publishes minimal Child Profile operations and normalization in OpenAPI", async () => {
    const contract = await openApi().json();

    expect(
      contract.paths[
        "/api/v1/households/{householdId}/child-profiles"
      ],
    ).toMatchObject({
      get: { summary: expect.any(String) },
      post: {
        summary: expect.any(String),
        description: expect.stringContaining("whitespace"),
      },
    });
    expect(contract.components.schemas.ChildProfileInput).toEqual({
      type: "object",
      additionalProperties: false,
      required: ["displayName"],
      properties: {
        displayName: { type: "string", minLength: 1, maxLength: 80 },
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

  async function createHousehold(
    session: Awaited<ReturnType<typeof signIn>>,
    name = "Rivera Household",
  ) {
    const handlers = createHouseholdHandlers(testDatabase.db, session.auth);
    const response = await handlers.create(
      new Request("http://localhost:3000/api/v1/households", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: session.cookie,
        },
        body: JSON.stringify({
          name,
          timeZone: "America/Los_Angeles",
          bankDay: "SATURDAY",
          currency: "USD",
          conversionRate: { stars: 3, minorUnits: 100 },
          awardWarningThreshold: 25,
        }),
      }),
    );
    expect(response.status).toBe(201);
    return (await response.json()).data.household.id as string;
  }
});

function childProfileRequest(
  cookie: string,
  householdId: string,
  body: unknown,
) {
  return new Request(
    `http://localhost:3000/api/v1/households/${householdId}/child-profiles`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
      },
      body: JSON.stringify(body),
    },
  );
}
