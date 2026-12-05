import { randomUUID } from "node:crypto";

import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET as openApi } from "@/app/api/openapi.json/route";
import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createCatalogHandlers } from "@/server/catalog/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { childProfile } from "@/server/db/schema";
import { createHouseholdHandlers } from "@/server/households/http";
import { createPurchaseContributionHandlers } from "@/server/purchase-contributions/http";
import { createRedemptionHandlers } from "@/server/redemptions/http";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("Correction and Error Acknowledgment REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("reverses a standalone erroneous Star Award and preserves the original entry, visibly linked", async () => {
    const context = await createContext("standalone-correction@example.com");
    const award = await awardStars(context, 10, "Mistaken award");

    const response = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Awarded the wrong child by mistake",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        commandId: expect.any(String),
        childProfile: {
          id: context.childProfileId,
          availableStars: 0,
          reservedStars: 0,
        },
        cancelledRedemptions: [],
        ledgerEntry: {
          type: "CORRECTION",
          amount: -10,
          note: "Awarded the wrong child by mistake",
          correctedEntry: {
            id: award.ledgerEntry.id,
            type: "STAR_AWARD",
            amount: 10,
          },
        },
      },
    });

    const ledger = await readLedger(context);
    expect(ledger.data.childProfile.availableStars).toBe(0);
    expect(ledger.data.ledgerEntries).toHaveLength(2);
    const original = ledger.data.ledgerEntries.find(
      (entry: { id: string }) => entry.id === award.ledgerEntry.id,
    );
    expect(original).toMatchObject({
      type: "STAR_AWARD",
      amount: 10,
      resolution: { type: "CORRECTION" },
    });
    const correction = ledger.data.ledgerEntries.find(
      (entry: { type: string }) => entry.type === "CORRECTION",
    );
    expect(correction).toMatchObject({
      amount: -10,
      correctedEntry: { id: award.ledgerEntry.id, type: "STAR_AWARD" },
    });
  });

  it("atomically cancels a pending Redemption funded by the erroneous Award before reversing it", async () => {
    const context = await createContext("cascade-correction@example.com");
    const award = await awardStars(context, 10, "Mistaken award");
    const reward = await createReward(context, "Movie night", 8);
    const redemptionId = await reserve(context, reward.id);

    const response = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "This award should never have happened",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.childProfile.availableStars).toBe(0);
    expect(body.data.childProfile.reservedStars).toBe(0);
    expect(body.data.cancelledRedemptions).toHaveLength(1);
    expect(body.data.cancelledRedemptions[0]).toMatchObject({
      id: redemptionId,
      status: "CANCELLED",
    });

    const redemptions = await context.redemptionHandlers.list(
      listRedemptionsRequest(context),
      context.householdId,
    );
    const redemptionsBody = await redemptions.json();
    expect(redemptionsBody.data.redemptions).toEqual([
      expect.objectContaining({ id: redemptionId, status: "CANCELLED" }),
    ]);
  });

  it("rejects a financial reversal when the erroneous Award's Stars were already fulfilled", async () => {
    const context = await createContext("fulfilled-correction@example.com");
    const award = await awardStars(context, 10, "Mistaken award");
    const reward = await createReward(context, "Movie night", 10);
    const redemptionId = await reserve(context, reward.id);
    await context.redemptionHandlers.fulfill(
      fulfillRequest(context.cookie, { commandId: randomUUID() }),
      context.householdId,
      redemptionId,
    );

    const response = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "This award should never have happened",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "CORRECTION_VALUE_ALREADY_CONSUMED" },
    });
  });

  it("rejects a financial reversal when the erroneous Award's Stars were consumed by a Purchase Contribution", async () => {
    const context = await createContext("purchase-correction@example.com");
    const award = await awardStars(context, 10, "Mistaken award");
    await context.purchaseContributionHandlers.create(
      purchaseContributionRequest(context.cookie, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        itemDescription: "Art supplies",
        itemPriceMinorUnits: 1_000,
        starAmount: 10,
      }),
      context.householdId,
    );

    const response = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "This award should never have happened",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );

    expect(response.status).toBe(409);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "CORRECTION_VALUE_ALREADY_CONSUMED" },
    });

    const acknowledgment = await context.handlers.acknowledgeError(
      errorAcknowledgmentRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Cannot reverse — Stars already contributed toward a purchase",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(acknowledgment.status).toBe(201);
    await expect(acknowledgment.json()).resolves.toMatchObject({
      data: {
        childProfile: {
          id: context.childProfileId,
          availableStars: 0,
          reservedStars: 0,
        },
        ledgerEntry: {
          type: "ERROR_ACKNOWLEDGMENT",
          amount: 0,
          note: "Cannot reverse — Stars already contributed toward a purchase",
          correctedEntry: { id: award.ledgerEntry.id, type: "STAR_AWARD" },
        },
      },
    });
  });

  it("reverses a Purchase Contribution correction without ever risking child debt", async () => {
    const context = await createContext("reverse-purchase@example.com");
    await awardStars(context, 20, "Chores");
    const contribution = await context.purchaseContributionHandlers.create(
      purchaseContributionRequest(context.cookie, {
        commandId: randomUUID(),
        childProfileId: context.childProfileId,
        itemDescription: "Art supplies",
        itemPriceMinorUnits: 1_000,
        starAmount: 6,
      }),
      context.householdId,
    );
    const contributionEntry = (await contribution.json()).data.ledgerEntry as {
      id: string;
    };

    const response = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Recorded the wrong Star amount",
      }),
      context.householdId,
      contributionEntry.id,
    );

    expect(response.status).toBe(201);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        childProfile: { availableStars: 20, reservedStars: 0 },
        ledgerEntry: {
          type: "CORRECTION",
          amount: 6,
          correctedEntry: { id: contributionEntry.id, type: "PURCHASE_CONTRIBUTION" },
        },
      },
    });
  });

  it("rejects repeated Correction attempts against an already reversed entry", async () => {
    const context = await createContext("repeated-correction@example.com");
    const award = await awardStars(context, 10, "Mistaken award");
    const first = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "First correction",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(first.status).toBe(201);

    const second = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Second attempt should fail",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(second.status).toBe(409);
    await expect(second.json()).resolves.toMatchObject({
      error: { code: "LEDGER_ENTRY_ALREADY_REVERSED" },
    });

    const ackAfterCorrection = await context.handlers.acknowledgeError(
      errorAcknowledgmentRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Should also fail",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(ackAfterCorrection.status).toBe(409);
    await expect(ackAfterCorrection.json()).resolves.toMatchObject({
      error: { code: "LEDGER_ENTRY_ALREADY_REVERSED" },
    });
  });

  it("rejects Correction of a Redemption lifecycle entry but allows an Error Acknowledgment for it", async () => {
    const context = await createContext("ineligible-correction@example.com");
    await awardStars(context, 20, "Chores");
    const reward = await createReward(context, "Movie night", 8);
    const redemptionId = await reserve(context, reward.id);
    const ledger = await readLedger(context);
    const reservedEntry = ledger.data.ledgerEntries.find(
      (entry: { type: string }) => entry.type === "REDEMPTION_RESERVED",
    );

    const correction = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Should not be correctable directly",
      }),
      context.householdId,
      reservedEntry.id,
    );
    expect(correction.status).toBe(409);
    await expect(correction.json()).resolves.toMatchObject({
      error: { code: "LEDGER_ENTRY_TYPE_INELIGIBLE" },
    });

    const acknowledgment = await context.handlers.acknowledgeError(
      errorAcknowledgmentRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Recording the mistake without a financial reversal",
      }),
      context.householdId,
      reservedEntry.id,
    );
    expect(acknowledgment.status).toBe(201);
    await expect(acknowledgment.json()).resolves.toMatchObject({
      data: {
        childProfile: {
          id: context.childProfileId,
          availableStars: 12,
          reservedStars: 8,
        },
        ledgerEntry: {
          type: "ERROR_ACKNOWLEDGMENT",
          amount: 0,
          correctedEntry: { id: reservedEntry.id, type: "REDEMPTION_RESERVED" },
        },
      },
    });

    void redemptionId;
  });

  it("rejects an Error Acknowledgment of a Correction or Error Acknowledgment Ledger Entry itself", async () => {
    const context = await createContext("no-ack-of-resolution@example.com");
    const award = await awardStars(context, 10, "Mistaken award");
    const correction = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Wrong child received this award",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(correction.status).toBe(201);
    const correctionEntry = (await correction.json()).data
      .ledgerEntry as { id: string };

    const acknowledgment = await context.handlers.acknowledgeError(
      errorAcknowledgmentRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Should not be acknowledgeable",
      }),
      context.householdId,
      correctionEntry.id,
    );
    expect(acknowledgment.status).toBe(409);
    await expect(acknowledgment.json()).resolves.toMatchObject({
      error: { code: "LEDGER_ENTRY_TYPE_INELIGIBLE" },
    });
  });

  it("rejects an Error Acknowledgment when the erroneous entry can still be safely corrected", async () => {
    const context = await createContext("still-reversible-ack@example.com");
    const award = await awardStars(context, 10, "Mistaken award");

    const acknowledgment = await context.handlers.acknowledgeError(
      errorAcknowledgmentRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Attempting to acknowledge instead of correcting",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(acknowledgment.status).toBe(409);
    await expect(acknowledgment.json()).resolves.toMatchObject({
      error: { code: "LEDGER_ENTRY_STILL_REVERSIBLE" },
    });

    const correction = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Correcting it directly instead",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(correction.status).toBe(201);
  });

  it("rejects a Correction and an Error Acknowledgment for an archived Child Profile, consistent with other writes", async () => {
    const context = await createContext("archived-correction@example.com");
    const award = await awardStars(context, 10, "Chores");
    await testDatabase.db
      .update(childProfile)
      .set({ archivedAt: new Date() })
      .where(eq(childProfile.id, context.childProfileId));

    const correction = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Should be rejected because the Child Profile is archived",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(correction.status).toBe(404);
    await expect(correction.json()).resolves.toMatchObject({
      error: { code: "CHILD_PROFILE_NOT_FOUND" },
    });

    const acknowledgment = await context.handlers.acknowledgeError(
      errorAcknowledgmentRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Should be rejected because the Child Profile is archived",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(acknowledgment.status).toBe(404);
    await expect(acknowledgment.json()).resolves.toMatchObject({
      error: { code: "CHILD_PROFILE_NOT_FOUND" },
    });
  });

  it("cancels only the causally later pending Redemption funded by a corrected Award, not an earlier legitimate one", async () => {
    const context = await createContext("causality-correction@example.com");
    await awardStars(context, 10, "Chores");
    const earlyReward = await createReward(context, "Comic book", 10);
    const legitimateRedemptionId = await reserve(context, earlyReward.id);

    const mistakenAward = await awardStars(
      context,
      5,
      "Duplicate award recorded by mistake",
    );
    const lateReward = await createReward(context, "Sticker pack", 5);
    const laterRedemptionId = await reserve(context, lateReward.id);

    const response = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "Duplicate award recorded by mistake",
      }),
      context.householdId,
      mistakenAward.ledgerEntry.id,
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.data.cancelledRedemptions).toHaveLength(1);
    expect(body.data.cancelledRedemptions[0]).toMatchObject({
      id: laterRedemptionId,
      status: "CANCELLED",
    });

    const redemptions = await context.redemptionHandlers.list(
      listRedemptionsRequest(context),
      context.householdId,
    );
    const redemptionsBody = await redemptions.json();
    const statusById = Object.fromEntries(
      redemptionsBody.data.redemptions.map(
        (redemption: { id: string; status: string }) => [
          redemption.id,
          redemption.status,
        ],
      ),
    );
    expect(statusById[legitimateRedemptionId]).toBe("PENDING");
    expect(statusById[laterRedemptionId]).toBe("CANCELLED");
  });

  it("rejects Corrections of a Ledger Entry that does not exist and enforces Household authorization", async () => {
    const owner = await createContext("correction-owner@example.com");
    const other = await createContext("correction-other@example.com");
    const award = await awardStars(owner, 10, "Chores");

    const missing = await owner.handlers.correct(
      correctionRequest(owner.cookie, {
        commandId: randomUUID(),
        reason: "No such entry",
      }),
      owner.householdId,
      randomUUID(),
    );
    expect(missing.status).toBe(404);
    await expect(missing.json()).resolves.toMatchObject({
      error: { code: "LEDGER_ENTRY_NOT_FOUND" },
    });

    const crossHousehold = await other.handlers.correct(
      correctionRequest(other.cookie, {
        commandId: randomUUID(),
        reason: "Not this Guardian's Household",
      }),
      owner.householdId,
      award.ledgerEntry.id,
    );
    expect(crossHousehold.status).toBe(404);
    await expect(crossHousehold.json()).resolves.toMatchObject({
      error: { code: "HOUSEHOLD_NOT_FOUND" },
    });
  });

  it("rejects invalid Correction and Error Acknowledgment input", async () => {
    const context = await createContext("invalid-correction@example.com");
    const award = await awardStars(context, 10, "Chores");

    const invalidCorrection = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(invalidCorrection.status).toBe(400);
    await expect(invalidCorrection.json()).resolves.toMatchObject({
      error: { code: "CORRECTION_INVALID" },
    });

    const invalidAcknowledgment = await context.handlers.acknowledgeError(
      errorAcknowledgmentRequest(context.cookie, {
        commandId: randomUUID(),
        reason: "",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(invalidAcknowledgment.status).toBe(400);
    await expect(invalidAcknowledgment.json()).resolves.toMatchObject({
      error: { code: "ERROR_ACKNOWLEDGMENT_INVALID" },
    });
  });

  it("replays the original result for a retried Command ID, reconciling an offline Correction", async () => {
    const context = await createContext("offline-correction@example.com");
    const award = await awardStars(context, 10, "Mistaken award");
    const commandId = randomUUID();
    const body = { commandId, reason: "Wrong child received the award" };

    const first = await context.handlers.correct(
      correctionRequest(context.cookie, body),
      context.householdId,
      award.ledgerEntry.id,
    );
    const retry = await context.handlers.correct(
      correctionRequest(context.cookie, body),
      context.householdId,
      award.ledgerEntry.id,
    );

    expect(first.status).toBe(201);
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual(await first.json());

    const conflicting = await context.handlers.correct(
      correctionRequest(context.cookie, {
        commandId,
        reason: "A different reason reusing the same Command ID",
      }),
      context.householdId,
      award.ledgerEntry.id,
    );
    expect(conflicting.status).toBe(409);
    await expect(conflicting.json()).resolves.toMatchObject({
      error: { code: "COMMAND_ID_CONFLICT" },
    });
  });

  it("documents Correction and Error Acknowledgment endpoints", async () => {
    const contract = await openApi().json();
    expect(
      contract.paths[
        "/api/v1/households/{householdId}/ledger-entries/{ledgerEntryId}/corrections"
      ],
    ).toMatchObject({ post: { summary: expect.any(String) } });
    expect(
      contract.paths[
        "/api/v1/households/{householdId}/ledger-entries/{ledgerEntryId}/error-acknowledgments"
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
          body: JSON.stringify({ displayName: "Mia" }),
        },
      ),
      householdId,
    );
    const childProfileId = (await createdChild.json()).data.childProfile
      .id as string;

    return {
      cookie,
      householdId,
      childProfileId,
      handlers: createStarLedgerHandlers(testDatabase.db, auth),
      redemptionHandlers: createRedemptionHandlers(testDatabase.db, auth),
      catalogHandlers: createCatalogHandlers(testDatabase.db, auth),
      purchaseContributionHandlers: createPurchaseContributionHandlers(
        testDatabase.db,
        auth,
      ),
    };
  }

  async function awardStars(context: Context, amount: number, note: string) {
    const response = await context.handlers.award(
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
    return (await response.json()).data as {
      ledgerEntry: { id: string };
    };
  }

  async function createReward(context: Context, name: string, price: number) {
    const response = await context.catalogHandlers.create(
      new Request("http://localhost/catalog", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: context.cookie,
        },
        body: JSON.stringify({ commandId: randomUUID(), name, price }),
      }),
      context.householdId,
    );
    return (await response.json()).data.catalogReward as { id: string };
  }

  async function reserve(context: Context, catalogRewardId: string) {
    const response = await context.redemptionHandlers.create(
      new Request("http://localhost/redemptions", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: context.cookie,
        },
        body: JSON.stringify({
          commandId: randomUUID(),
          childProfileId: context.childProfileId,
          catalogRewardId,
        }),
      }),
      context.householdId,
    );
    return (await response.json()).data.redemption.id as string;
  }

  async function readLedger(context: Context) {
    const response = await context.handlers.ledger(
      new Request(
        `http://localhost/api/v1/households/${context.householdId}/child-profiles/${context.childProfileId}/ledger`,
        { headers: { cookie: context.cookie } },
      ),
      context.householdId,
      context.childProfileId,
    );
    return response.json();
  }

  function listRedemptionsRequest(context: Context) {
    return new Request(
      `http://localhost/api/v1/households/${context.householdId}/redemptions`,
      { headers: { cookie: context.cookie } },
    );
  }

  function fulfillRequest(cookie: string, body: unknown) {
    return new Request("http://localhost/fulfill", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }

  function purchaseContributionRequest(cookie: string, body: unknown) {
    return new Request("http://localhost/purchase-contributions", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }

  function correctionRequest(cookie: string, body: unknown) {
    return new Request("http://localhost/corrections", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }

  function errorAcknowledgmentRequest(cookie: string, body: unknown) {
    return new Request("http://localhost/error-acknowledgments", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });
  }
});
