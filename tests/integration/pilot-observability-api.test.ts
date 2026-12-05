import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createBankDayHandlers } from "@/server/bank-days/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { createOfflineCommandHandlers } from "@/server/offline-commands/http";
import { createBrowserDiagnosticHandler } from "@/server/observability/http";
import { createProductEventHandlers } from "@/server/product-events/http";
import { createProductEventMaintenanceHandler } from "@/server/product-events/maintenance";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import { FakeEmailCodeDelivery } from "../support/fake-email-code-delivery";
import { startTestDatabase } from "../support/postgres";

// Approved seams: REST with real PostgreSQL; time is a controllable system boundary.
describe("private first-party pilot events REST interface", () => {
  let database: Awaited<ReturnType<typeof startTestDatabase>>;
  beforeAll(async () => { database = await startTestDatabase(); });
  afterAll(async () => { await database?.stop(); });

  it("counts accepted awards once across direct and queued retries without exposing family details", async () => {
    const context = await createContext();
    const commandId = randomUUID();
    const payload = {
      childProfileId: context.childProfileId,
      amount: 4,
      note: "Private household note, not analytics",
    };
    for (let retry = 0; retry < 2; retry++) {
      const response = await context.ledger.award(
        jsonRequest(context.cookie, { commandId, ...payload }), context.householdId,
      );
      expect(response.status).toBe(retry === 0 ? 201 : 200);
    }
    const commands = {
      commands: [
        { commandId, type: "STAR_AWARD", causalPredecessorIds: [], payload },
        { commandId: randomUUID(), type: "STAR_AWARD", causalPredecessorIds: [], payload },
      ],
    };
    for (let retry = 0; retry < 2; retry++) {
      const response = await context.commands.process(
        jsonRequest(context.cookie, commands), context.householdId,
      );
      expect(response.status).toBe(200);
    }
    const summary = await context.events.summary(readRequest(context.cookie), context.householdId);
    expect(summary.status).toBe(200);
    expect(await summary.json()).toEqual({
      data: {
        retentionDays: 90,
        since: expect.any(String),
        until: expect.any(String),
        events: [{ type: "STAR_AWARD", outcome: "ACCEPTED", count: 2 }],
      },
    });
  });

  it("requires the operator secret to expire 90-day events, preserves the Ledger, and never restores expired retry events", async () => {
    const context = await createContext();
    const now = new Date("2026-12-01T12:00:00.000Z");
    const cutoff = new Date("2026-09-02T12:00:00.000Z");
    const oldAward = {
      commandId: randomUUID(), childProfileId: context.childProfileId, amount: 4, note: "Private old note",
    };
    const oldLedger = createStarLedgerHandlers(database.db, context.auth, () => cutoff);
    expect((await oldLedger.award(jsonRequest(context.cookie, oldAward), context.householdId)).status).toBe(201);
    const newerLedger = createStarLedgerHandlers(database.db, context.auth, () => new Date("2026-09-02T12:00:00.001Z"));
    expect((await newerLedger.award(
      jsonRequest(context.cookie, { ...oldAward, commandId: randomUUID() }), context.householdId,
    )).status).toBe(201);

    const maintenance = createProductEventMaintenanceHandler(database.db, {
      secret: "test-maintenance-secret-at-least-thirty-two-characters", clock: () => now,
    });
    expect((await maintenance(new Request("http://localhost/api/internal/product-events/retention"))).status).toBe(401);
    expect((await maintenance(new Request("http://localhost/api/internal/product-events/retention", {
      headers: { authorization: "Bearer wrong-secret" },
    }))).status).toBe(401);
    const maintain = () => maintenance(new Request("http://localhost/api/internal/product-events/retention", {
      method: "POST", headers: { authorization: "Bearer test-maintenance-secret-at-least-thirty-two-characters" },
    }));
    expect(await (await maintain()).json()).toEqual({ data: { deleted: 1, retentionDays: 90 } });
    const summary = await createProductEventHandlers(database.db, context.auth, () => now)
      .summary(readRequest(context.cookie), context.householdId);
    expect((await summary.json()).data.events).toEqual([{ type: "STAR_AWARD", outcome: "ACCEPTED", count: 1 }]);
    const history = await context.ledger.ledger(readRequest(context.cookie), context.householdId, context.childProfileId);
    expect((await history.json()).data).toMatchObject({
      ledgerEntries: [expect.any(Object), expect.any(Object)],
      childProfile: { availableStars: 8 },
    });
    expect((await oldLedger.award(jsonRequest(context.cookie, oldAward), context.householdId)).status).toBe(200);
    expect(await (await maintain()).json()).toEqual({ data: { deleted: 0, retentionDays: 90 } });
  });

  it("isolates summaries and permanently erases deleted Household events rather than merely hiding them", async () => {
    const maintenance = createProductEventMaintenanceHandler(database.db, {
      secret: "test-maintenance-secret-at-least-thirty-two-characters",
      clock: () => new Date("2040-01-01T00:00:00.000Z"),
    });
    const maintain = () => maintenance(new Request("http://localhost/api/internal/product-events/retention", {
      method: "POST", headers: { authorization: "Bearer test-maintenance-secret-at-least-thirty-two-characters" },
    }));
    await maintain();
    const owner = await createContext();
    const other = await createContext();
    for (const context of [owner, other]) {
      expect((await context.ledger.award(jsonRequest(context.cookie, {
        commandId: randomUUID(), childProfileId: context.childProfileId, amount: 4, note: "Private award",
      }), context.householdId)).status).toBe(201);
    }
    expect((await owner.events.summary(readRequest(), owner.householdId)).status).toBe(401);
    expect((await other.events.summary(readRequest(other.cookie), owner.householdId)).status).toBe(404);
    expect((await owner.events.summary(readRequest(owner.cookie), owner.householdId)).headers.get("cache-control")).toBe("private, no-store");
    const deleted = await owner.commands.process(jsonRequest(owner.cookie, {
      commands: [{
        commandId: randomUUID(), type: "HOUSEHOLD_DELETE", causalPredecessorIds: [],
        payload: { confirmationName: "Private Household" },
      }],
    }), owner.householdId);
    expect((await deleted.json()).data.outcomes[0].status).toBe("ACCEPTED");
    expect((await owner.events.summary(readRequest(owner.cookie), owner.householdId)).status).toBe(404);
    expect((await other.events.summary(readRequest(other.cookie), other.householdId)).status).toBe(200);
    // The operator API counts one surviving expired event, not the erased Household's event.
    expect(await (await maintain()).json()).toEqual({ data: { deleted: 1, retentionDays: 90 } });
  });

  it("counts completed Bank Days from the direct API without storing the child choice or inventing a four-week metric", async () => {
    const context = await createContext();
    const now = new Date(Date.now() + 14 * 86_400_000);
    const bankDays = createBankDayHandlers(database.db, context.auth, () => now);
    const body = {
      commandId: randomUUID(), choice: "KEEP",
      acknowledgments: { starAwards: true, pendingRedemptions: true, balances: true, upcomingCatalogChanges: true },
    };
    for (let retry = 0; retry < 2; retry++) {
      const completed = await bankDays.complete(jsonRequest(context.cookie, body), context.householdId, context.childProfileId);
      expect(completed.status).toBe(retry === 0 ? 201 : 200);
    }
    const summary = await createProductEventHandlers(database.db, context.auth, () => now)
      .summary(readRequest(context.cookie), context.householdId);
    expect((await summary.json()).data.events).toEqual([{ type: "BANK_DAY_COMPLETED", outcome: "ACCEPTED", count: 1 }]);
  });

  it("relays only authenticated categorical browser errors, never browser cookies, URLs, IP headers or diagnostic details", async () => {
    const context = await createContext();
    const sent: RequestInit[] = [];
    const diagnostics = createBrowserDiagnosticHandler(context.auth, {
      environment: "production",
      dsn: "https://0123456789abcdef0123456789abcdef@collector.invalid/42",
      fetch: async (_url, init) => { sent.push(init!); return new Response(null, { status: 200 }); },
    });
    expect((await diagnostics(jsonRequest("", { type: "TypeError" }))).status).toBe(401);
    expect((await diagnostics(jsonRequest(context.cookie, { type: "TypeError", note: "Private note" }))).status).toBe(400);
    expect((await diagnostics(jsonRequest(context.cookie, { type: "Private exception name" }))).status).toBe(400);
    expect(sent).toHaveLength(0);
    const response = await diagnostics(new Request("http://localhost/api/v1/diagnostics", {
      method: "POST", headers: {
        cookie: context.cookie, "content-type": "application/json",
        "x-forwarded-for": "192.0.2.1", referer: "https://private.example/?token=private",
      }, body: JSON.stringify({ type: "TypeError" }),
    }));
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ data: { received: true } });
    expect(sent).toHaveLength(1);
    const event = JSON.parse((sent[0].body as string).split("\n")[2]);
    expect(event).toEqual({
      event_id: expect.any(String), timestamp: expect.any(Number), platform: "javascript", level: "error",
      exception: { values: [{ type: "TypeError", value: "Production error; private details removed." }] },
      tags: { runtime: "browser" },
    });
    expect(sent[0].headers).toEqual({ "content-type": "application/x-sentry-envelope" });
    expect(JSON.stringify(sent)).not.toContain(context.cookie);
  });

  it("returns an explicit unavailable error instead of accepting diagnostics when reporting is disabled, misconfigured or fails", async () => {
    const context = await createContext();
    const dsn = "https://0123456789abcdef0123456789abcdef@collector.invalid/42";
    for (const options of [
      { environment: "production", dsn: undefined },
      { environment: "production", dsn: "https://invalid@collector.invalid/42" },
      { environment: "test", dsn },
      {
        environment: "production", dsn,
        fetch: async () => { throw new Error("Private collector failure: private@example.com token"); },
      },
      {
        environment: "production", dsn,
        fetch: async () => new Response("Private upstream body", { status: 500 }),
      },
    ]) {
      const diagnostics = createBrowserDiagnosticHandler(context.auth, options);
      const response = await diagnostics(jsonRequest(context.cookie, { type: "TypeError" }));
      expect(response.status).toBe(503);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({
        error: { code: "DIAGNOSTIC_UNAVAILABLE", message: "Production error reporting is unavailable." },
      });
    }
  });

  async function createContext() {
    const email = `pilot-${randomUUID()}@example.com`;
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: database.db, delivery, baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const signIn = createAuthHandlers(auth);
    await signIn.requestCode(jsonRequest("", { email }));
    const session = await signIn.signIn(jsonRequest("", { email, code: delivery.codeFor(email) }));
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const created = await createHouseholdHandlers(database.db, auth).create(jsonRequest(cookie, {
      name: "Private Household", timeZone: "America/Los_Angeles", bankDay: "SATURDAY",
      currency: "USD", conversionRate: { stars: 3, minorUnits: 100 }, awardWarningThreshold: 25,
    }));
    const householdId = (await created.json()).data.household.id as string;
    const child = await createChildProfileHandlers(database.db, auth).create(
      jsonRequest(cookie, { displayName: "Private Child" }), householdId,
    );
    return {
      auth, cookie, householdId, childProfileId: (await child.json()).data.childProfile.id as string,
      ledger: createStarLedgerHandlers(database.db, auth),
      commands: createOfflineCommandHandlers(database.db, auth),
      events: createProductEventHandlers(database.db, auth),
    };
  }
});

function jsonRequest(cookie: string, body: unknown) {
  return new Request("http://localhost/api/v1/test", {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function readRequest(cookie = "") {
  return new Request("http://localhost/api/v1/test", { headers: { cookie } });
}
