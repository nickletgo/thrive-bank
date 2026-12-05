import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET as openApi } from "@/app/api/openapi.json/route";
import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createBankDayHandlers } from "@/server/bank-days/http";
import { createCatalogHandlers } from "@/server/catalog/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { createOfflineCommandHandlers } from "@/server/offline-commands/http";
import { createPurchaseContributionHandlers } from "@/server/purchase-contributions/http";
import { createRedemptionHandlers } from "@/server/redemptions/http";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("private Household lifecycle REST interface", () => {
  let database: Awaited<ReturnType<typeof startTestDatabase>>;
  beforeAll(async () => { database = await startTestDatabase(); });
  afterAll(async () => { await database.stop(); });

  it("archives a Child Profile without losing its Stars or readable History", async () => {
    const context = await createContext();
    await process(context, [command("STAR_AWARD", {
      childProfileId: context.childId, amount: 12, note: "Helped with dinner",
    })]);
    const archive = command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId });
    const accepted = await process(context, [archive]);
    expect(accepted.status).toBe(200);
    const result = await accepted.json();
    expect(result.data.outcomes[0]).toMatchObject({
      commandId: archive.commandId,
      status: "ACCEPTED",
      result: { data: { childProfile: {
        id: context.childId, archivedAt: expect.any(String),
        availableStars: 12, reservedStars: 0,
      } } },
    });
    const active = await context.children.list(request(context, "/child-profiles"), context.householdId);
    expect((await active.json()).data.childProfiles).toEqual([]);
    const all = await context.children.list(request(context, "/child-profiles?includeArchived=true"), context.householdId);
    expect((await all.json()).data.childProfiles).toEqual([result.data.outcomes[0].result.data.childProfile]);
    const history = await context.ledger.ledger(request(context, `/child-profiles/${context.childId}/ledger`), context.householdId, context.childId);
    expect((await history.json()).data).toMatchObject({
      childProfile: { id: context.childId, availableStars: 12 },
      ledgerEntries: [{ type: "STAR_AWARD", amount: 12, note: "Helped with dinner" }],
    });
    expect(await (await process(context, [archive])).json()).toEqual(result);
  });

  it("restores an archived Child Profile with its complete History and derived Stars", async () => {
    const context = await createContext();
    await process(context, [command("STAR_AWARD", {
      childProfileId: context.childId, amount: 9, note: "Prepared breakfast",
    }), command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId })]);
    const restored = await process(context, [command("CHILD_PROFILE_RESTORE", { childProfileId: context.childId })]);
    expect(restored.status).toBe(200);
    expect((await restored.json()).data.outcomes[0]).toMatchObject({
      status: "ACCEPTED",
      result: { data: { childProfile: { id: context.childId, archivedAt: null, availableStars: 9, reservedStars: 0 } } },
    });
    const active = await context.children.list(request(context, "/child-profiles"), context.householdId);
    expect((await active.json()).data.childProfiles).toMatchObject([{ id: context.childId, availableStars: 9, archivedAt: null }]);
    const history = await context.ledger.ledger(request(context, `/child-profiles/${context.childId}/ledger`), context.householdId, context.childId);
    expect((await history.json()).data.ledgerEntries).toMatchObject([{ type: "STAR_AWARD", amount: 9 }]);
  });

  it("requires pending Redemptions to be resolved before accepting archive", async () => {
    const context = await createContext();
    const reward = command("CATALOG_REWARD_CREATE", { name: "Movie night", price: 8 });
    const setup = await process(context, [
      reward,
      command("STAR_AWARD", { childProfileId: context.childId, amount: 12, note: "Helped" }),
      command("REDEMPTION_CREATE", { childProfileId: context.childId, catalogRewardId: reward.commandId }),
    ]);
    const redemptionId = (await setup.json()).data.outcomes[2].result.data.redemption.id;
    const blocked = await process(context, [command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId })]);
    expect((await blocked.json()).data.outcomes[0]).toMatchObject({
      status: "REJECTED",
      error: { code: "CHILD_PROFILE_PENDING_REDEMPTIONS", message: expect.stringContaining("pending Redemptions") },
    });
    const cancel = command("REDEMPTION_CANCEL", { redemptionId, reason: "Changed plans" });
    const archive = command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId }, [cancel.commandId]);
    const resolved = await process(context, [archive, cancel]);
    expect((await resolved.json()).data.outcomes).toMatchObject([
      { commandId: cancel.commandId, status: "ACCEPTED" },
      { commandId: archive.commandId, status: "ACCEPTED", result: { data: {
        childProfile: { archivedAt: expect.any(String), availableStars: 12, reservedStars: 0 },
      } } },
    ]);
  });

  it("permanently deletes only the named Household and rejects stale resources and commands", async () => {
    const context = await createContext();
    const reward = command("CATALOG_REWARD_CREATE", { name: "Private movie", price: 8 });
    const award = command("STAR_AWARD", { childProfileId: context.childId, amount: 12, note: "Private note" });
    const setup = await process(context, [
      reward, award,
      command("REDEMPTION_CREATE", { childProfileId: context.childId, catalogRewardId: reward.commandId }),
    ]);
    const cursor = (await setup.json()).data.cursor;
    const wrongName = await process(context, [command("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household " })]);
    expect(wrongName.status).toBe(200);
    expect((await wrongName.json()).data.outcomes[0]).toMatchObject({
      status: "REJECTED", error: { code: "HOUSEHOLD_CONFIRMATION_MISMATCH" },
    });
    expect((await context.households.read(request(context, ""), context.householdId)).status).toBe(200);
    const deletion = await process(context, [command("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household" })]);
    expect((await deletion.json()).data).toMatchObject({
      outcomes: [{ status: "ACCEPTED", result: { data: { deletedHouseholdId: context.householdId } } }],
      cursor: expect.any(String),
    });
    expect((await context.households.read(request(context, ""), context.householdId)).status).toBe(404);
    const households = await context.households.list(request(context, ""));
    expect((await households.json()).data.households).toEqual([]);
    expect((await context.children.list(request(context, "/child-profiles?includeArchived=true"), context.householdId)).status).toBe(404);
    expect((await context.ledger.ledger(request(context, `/child-profiles/${context.childId}/ledger`), context.householdId, context.childId)).status).toBe(404);
    expect((await context.ledger.changes(request(context, `/changes?cursor=${encodeURIComponent(cursor)}`), context.householdId)).status).toBe(404);
    expect((await process(context, [award])).status).toBe(404);
    expect((await context.children.create(request(context, "/child-profiles", { displayName: "Noah" }), context.householdId)).status).toBe(404);
  });

  it("replays only the identical deletion receipt after a lost response, including concurrent delivery", async () => {
    const context = await createContext();
    const deletion = command("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household" });
    const responses = await Promise.all([process(context, [deletion]), process(context, [deletion])]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const original = await responses[0].json();
    expect(await responses[1].json()).toEqual(original);
    expect(await (await process(context, [deletion])).json()).toEqual(original);
    expect(original.data.outcomes[0]).toEqual({
      commandId: deletion.commandId, status: "ACCEPTED",
      result: { data: { deletedHouseholdId: context.householdId } },
    });
    expect((await process(context, [{ ...deletion, payload: { confirmationName: "Other Household" } }])).status).toBe(404);
    expect((await process(context, [command("HOUSEHOLD_DELETE", deletion.payload)])).status).toBe(404);
    const otherGuardian = await createContext();
    expect((await process({ ...context, cookie: otherGuardian.cookie }, [deletion])).status).toBe(404);
    const conflicting = await process(otherGuardian, [deletion]);
    expect(conflicting.status).toBe(200);
    expect((await conflicting.json()).data.outcomes[0]).toMatchObject({
      status: "REJECTED", error: { code: "COMMAND_ID_CONFLICT" },
    });
    expect((await otherGuardian.households.read(request(otherGuardian, ""), otherGuardian.householdId)).status).toBe(200);
  });

  it("makes deletion terminal after its causal predecessors without resurrecting later outcomes", async () => {
    const context = await createContext();
    const award = command("STAR_AWARD", { childProfileId: context.childId, amount: 5, note: "Last award" });
    const deletion = command("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household" }, [award.commandId]);
    const later = command("CHILD_PROFILE_CREATE", { displayName: "Must not survive" }, [deletion.commandId]);
    const response = await process(context, [deletion, later, award]);
    expect(response.status).toBe(200);
    expect((await response.json()).data.outcomes).toMatchObject([
      { commandId: award.commandId, status: "ACCEPTED" },
      { commandId: deletion.commandId, status: "ACCEPTED", result: { data: { deletedHouseholdId: context.householdId } } },
      { commandId: later.commandId, status: "REJECTED", error: { code: "HOUSEHOLD_NOT_FOUND" } },
    ]);
    expect((await process(context, [later])).status).toBe(404);
    expect((await process(context, [award])).status).toBe(404);
    expect((await process(context, [deletion])).status).toBe(200);
  });

  it("serializes direct Star Awards with archival so accepted Stars cannot be hidden or lost", async () => {
    const context = await createContext();
    let acceptedAwards = 0;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await process(context, [command("CHILD_PROFILE_RESTORE", { childProfileId: context.childId })]);
      const [archive, award] = await Promise.all([
        process(context, [command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId })]),
        context.ledger.award(request(context, "/star-awards", {
          commandId: randomUUID(), childProfileId: context.childId, amount: 1, note: "Concurrent award",
        }), context.householdId),
      ]);
      expect(archive.status).toBe(200);
      expect((await archive.json()).data.outcomes[0].status).toBe("ACCEPTED");
      expect([201, 404]).toContain(award.status);
      if (award.status === 201) acceptedAwards += 1;
      const lateAward = await context.ledger.award(request(context, "/star-awards", {
        commandId: randomUUID(), childProfileId: context.childId, amount: 1, note: "Too late",
      }), context.householdId);
      expect(lateAward.status).toBe(404);
    }
    const history = await context.ledger.ledger(request(context, `/child-profiles/${context.childId}/ledger`), context.householdId, context.childId);
    const snapshot = (await history.json()).data;
    expect(snapshot.childProfile.availableStars).toBe(acceptedAwards);
    expect(snapshot.ledgerEntries).toHaveLength(acceptedAwards);
  });

  it("serializes direct Child Profile creation with deletion without foreign-key failures", async () => {
      const context = await createContext();
      let readingBody!: () => void;
      let finishBody!: () => void;
      const reading = new Promise<void>((resolve) => { readingBody = resolve; });
      const finish = new Promise<void>((resolve) => { finishBody = resolve; });
      const body = new ReadableStream({
        async pull(controller) {
          readingBody();
          await finish;
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ displayName: "Noah" })));
          controller.close();
        },
      }, { highWaterMark: 0 });
      const slowRequest = new Request(`http://localhost/api/v1/households/${context.householdId}/child-profiles`, {
        method: "POST", headers: { cookie: context.cookie, "content-type": "application/json" },
        body, duplex: "half",
      } as RequestInit);
      const creating = context.children.create(slowRequest, context.householdId);
      await reading;
      const deleted = await process(context, [command("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household" })]);
      finishBody();
      const created = await creating;
      expect(deleted.status).toBe(200);
      expect((await deleted.json()).data.outcomes[0].status).toBe("ACCEPTED");
      expect(created.status).toBe(404);
      expect((await context.children.list(request(context, "/child-profiles?includeArchived=true"), context.householdId)).status).toBe(404);
  });

  it("serializes direct Corrections with archival without deadlock or partial ledger effects", async () => {
    const context = await createContext();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      await process(context, [command("CHILD_PROFILE_RESTORE", { childProfileId: context.childId })]);
      const awarded = await process(context, [command("STAR_AWARD", {
        childProfileId: context.childId, amount: 1, note: "Correction race",
      })]);
      const entryId = (await awarded.json()).data.outcomes[0].result.data.ledgerEntry.id;
      const [correction, archive] = await Promise.all([
        context.ledger.correct(request(context, `/ledger-entries/${entryId}/corrections`, {
          commandId: randomUUID(), reason: "Wrong award",
        }), context.householdId, entryId),
        process(context, [command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId })]),
      ]);
      expect([201, 404]).toContain(correction.status);
      expect((await archive.json()).data.outcomes[0].status).toBe("ACCEPTED");
    }
  });

  it("rejects every new ledger, Redemption, Purchase Contribution and Bank Day action on an archived Child Profile", async () => {
    const context = await createContext();
    const reward = command("CATALOG_REWARD_CREATE", { name: "Movie night", price: 3 });
    const setup = await process(context, [
      reward, command("STAR_AWARD", { childProfileId: context.childId, amount: 12, note: "Helped" }),
      command("REDEMPTION_CREATE", { childProfileId: context.childId, catalogRewardId: reward.commandId }),
    ]);
    const outcomes = (await setup.json()).data.outcomes;
    const entryId = outcomes[1].result.data.ledgerEntry.id;
    const redemptionId = outcomes[2].result.data.redemption.id;
    await process(context, [
      command("REDEMPTION_FULFILL", { redemptionId }),
      command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId }),
    ]);
    const actions = [
      command("STAR_AWARD", { childProfileId: context.childId, amount: 1, note: "No new activity" }),
      command("REDEMPTION_CREATE", { childProfileId: context.childId, catalogRewardId: reward.commandId }),
      command("REDEMPTION_FULFILL", { redemptionId }),
      command("REDEMPTION_CANCEL", { redemptionId, reason: "Changed plans" }),
      command("PURCHASE_CONTRIBUTION", { childProfileId: context.childId, itemDescription: "Book", itemPriceMinorUnits: 100, starAmount: 1 }),
      command("CORRECTION", { ledgerEntryId: entryId, reason: "Wrong award" }),
      command("ERROR_ACKNOWLEDGMENT", { ledgerEntryId: entryId, reason: "Wrong award" }),
      command("BANK_DAY_COMPLETE", { childProfileId: context.childId, choice: "KEEP", acknowledgments }),
    ];
    const rejected = await process(context, actions);
    expect((await rejected.json()).data.outcomes).toMatchObject(actions.map((action) => ({
      commandId: action.commandId, status: "REJECTED", error: { code: "CHILD_PROFILE_NOT_FOUND" },
    })));
    const direct = await Promise.all([
      context.ledger.award(request(context, "/star-awards", { commandId: randomUUID(), ...actions[0].payload }), context.householdId),
      context.redemptions.create(request(context, "/redemptions", { commandId: randomUUID(), ...actions[1].payload }), context.householdId),
      context.redemptions.fulfill(request(context, `/redemptions/${redemptionId}/fulfill`, { commandId: randomUUID() }), context.householdId, redemptionId),
      context.redemptions.cancel(request(context, `/redemptions/${redemptionId}/cancel`, { commandId: randomUUID(), reason: "Changed plans" }), context.householdId, redemptionId),
      context.purchases.create(request(context, "/purchase-contributions", { commandId: randomUUID(), ...actions[4].payload }), context.householdId),
      context.ledger.correct(request(context, `/ledger-entries/${entryId}/corrections`, { commandId: randomUUID(), reason: "Wrong award" }), context.householdId, entryId),
      context.ledger.acknowledgeError(request(context, `/ledger-entries/${entryId}/error-acknowledgments`, { commandId: randomUUID(), reason: "Wrong award" }), context.householdId, entryId),
      context.bankDays.complete(request(context, `/bank-days/${context.childId}`, { commandId: randomUUID(), choice: "KEEP", acknowledgments }), context.householdId, context.childId),
    ]);
    expect(direct.map((response) => response.status)).toEqual(Array(8).fill(404));
    const history = await context.ledger.ledger(request(context, `/child-profiles/${context.childId}/ledger`), context.householdId, context.childId);
    expect((await history.json()).data).toMatchObject({
      childProfile: { availableStars: 9, reservedStars: 0 },
      ledgerEntries: [{ type: "REDEMPTION_FULFILLED" }, { type: "REDEMPTION_RESERVED" }, { type: "STAR_AWARD" }],
    });
  });

  it("documents lifecycle envelopes, archived state, inclusion queries and deletion replay privacy", async () => {
    const document = await openApi().json();
    expect(document.components.schemas.ChildProfile).toMatchObject({
      required: expect.arrayContaining(["archivedAt"]),
      properties: { archivedAt: { type: ["string", "null"], format: "date-time" } },
    });
    expect(document.paths["/api/v1/households/{householdId}/child-profiles"].get.parameters).toContainEqual({
      in: "query", name: "includeArchived", required: false,
      schema: { type: "boolean", default: false },
      description: expect.any(String),
    });
    expect(document.paths["/api/v1/households/{householdId}/commands"].post.description).toContain("deletion receipt");
    const variants = document.components.schemas.OfflineCommandEnvelope.oneOf;
    for (const type of ["CHILD_PROFILE_ARCHIVE", "CHILD_PROFILE_RESTORE", "HOUSEHOLD_DELETE"]) {
      expect(variants).toContainEqual(expect.objectContaining({
        properties: expect.objectContaining({ type: { type: "string", const: type } }),
      }));
    }
  });

  it("erases complete linked learning records and retries while preserving a second owned Household and another Guardian", async () => {
    const context = await createContext(new Date(Date.now() - 14 * 86_400_000));
    const secondCreated = await context.households.create(request(context, "", {
      name: "Second Household", timeZone: "America/Los_Angeles", bankDay: "SATURDAY",
      currency: "USD", conversionRate: { stars: 3, minorUnits: 100 }, awardWarningThreshold: 25,
    }));
    const secondId = (await secondCreated.json()).data.household.id as string;
    const second = { ...context, householdId: secondId };
    await process(second, [command("CHILD_PROFILE_CREATE", { displayName: "Other child" })]);
    const otherGuardian = await createContext();
    const secondBefore = await (await context.children.list(request(second, "/child-profiles"), secondId)).json();
    const otherBefore = await (await otherGuardian.children.list(request(otherGuardian, "/child-profiles"), otherGuardian.householdId)).json();

    const reward = command("CATALOG_REWARD_CREATE", { name: "Private movie", price: 3 });
    const award = command("STAR_AWARD", { childProfileId: context.childId, amount: 12, note: "Private earning" });
    const redemption = command("REDEMPTION_CREATE", { childProfileId: context.childId, catalogRewardId: reward.commandId });
    const initial = await (await process(context, [reward, award, redemption])).json();
    const redemptionId = initial.data.outcomes[2].result.data.redemption.id;
    const bankDay = command("BANK_DAY_COMPLETE", { childProfileId: context.childId, choice: "REDEEM", redemptionId, acknowledgments });
    const fulfilled = command("REDEMPTION_FULFILL", { redemptionId, note: "Private fulfillment" });
    const purchase = command("PURCHASE_CONTRIBUTION", { childProfileId: context.childId, itemDescription: "Private book", itemPriceMinorUnits: 100, starAmount: 3 });
    const next = await (await process(context, [bankDay, fulfilled, purchase])).json();
    expect(next.data.outcomes.map((outcome: { status: string }) => outcome.status)).toEqual(["ACCEPTED", "ACCEPTED", "ACCEPTED"]);
    const purchaseId = next.data.outcomes[2].result.data.ledgerEntry.id;
    const fulfillmentId = next.data.outcomes[1].result.data.ledgerEntry.id;
    const correction = command("CORRECTION", { ledgerEntryId: purchaseId, reason: "Private correction" });
    const acknowledgment = command("ERROR_ACKNOWLEDGMENT", { ledgerEntryId: fulfillmentId, reason: "Private explanation" });
    const final = await (await process(context, [correction, acknowledgment, command("REDEMPTION_CREATE", redemption.payload)])).json();
    expect(final.data.outcomes.map((outcome: { status: string }) => outcome.status)).toEqual(["ACCEPTED", "ACCEPTED", "ACCEPTED"]);
    const deleted = await process(context, [command("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household" })]);
    expect(deleted.status).toBe(200);
    expect((await deleted.json()).data.outcomes[0].status).toBe("ACCEPTED");
    const stale = await Promise.all([
      context.catalog.list(request(context, "/catalog"), context.householdId),
      context.redemptions.list(request(context, "/redemptions"), context.householdId),
      context.bankDays.read(request(context, `/bank-days/${context.childId}`), context.householdId, context.childId),
      context.bankDays.complete(request(context, `/bank-days/${context.childId}`, { commandId: bankDay.commandId, choice: "REDEEM", redemptionId, acknowledgments }), context.householdId, context.childId),
      context.ledger.correct(request(context, `/ledger-entries/${purchaseId}/corrections`, { commandId: correction.commandId, reason: "Private correction" }), context.householdId, purchaseId),
      context.ledger.acknowledgeError(request(context, `/ledger-entries/${fulfillmentId}/error-acknowledgments`, { commandId: acknowledgment.commandId, reason: "Private explanation" }), context.householdId, fulfillmentId),
      context.purchases.create(request(context, "/purchase-contributions", { commandId: purchase.commandId, ...purchase.payload }), context.householdId),
      context.redemptions.fulfill(request(context, `/redemptions/${redemptionId}/fulfill`, { commandId: fulfilled.commandId, note: "Private fulfillment" }), context.householdId, redemptionId),
      context.catalog.update(request(context, `/catalog/${reward.commandId}`, { commandId: randomUUID(), action: "SUSPEND" }), context.householdId, reward.commandId),
      process(context, [bankDay]), process(context, [correction]),
      context.ledger.changes(request(context, `/changes?cursor=${encodeURIComponent(final.data.cursor)}`), context.householdId),
    ]);
    expect(stale.map((response) => response.status)).toEqual(Array(stale.length).fill(404));
    expect(await (await context.children.list(request(second, "/child-profiles"), secondId)).json()).toEqual(secondBefore);
    expect(await (await otherGuardian.children.list(request(otherGuardian, "/child-profiles"), otherGuardian.householdId)).json()).toEqual(otherBefore);
    expect((await (await context.households.list(request(context, ""))).json()).data.households).toMatchObject([{ id: secondId, name: "Second Household" }]);
  });

  it("rejects archive and deletion whose explicit causal prerequisites are unavailable or rejected", async () => {
    const context = await createContext();
    const missing = await process(context, [command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId }, [randomUUID()])]);
    expect((await missing.json()).data.outcomes[0]).toMatchObject({
      status: "REJECTED", error: { code: "CAUSAL_PREDECESSOR_NOT_FOUND" },
    });
    const invalidAward = command("STAR_AWARD", { childProfileId: context.childId, amount: 25, note: "Needs confirmation" });
    const archive = command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId }, [invalidAward.commandId]);
    const deletion = command("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household" }, [archive.commandId]);
    const rejected = await process(context, [deletion, archive, invalidAward]);
    expect((await rejected.json()).data.outcomes).toMatchObject([
      { commandId: invalidAward.commandId, status: "REJECTED" },
      { commandId: archive.commandId, status: "REJECTED", error: { code: "CAUSAL_PREDECESSOR_REJECTED" } },
      { commandId: deletion.commandId, status: "REJECTED", error: { code: "CAUSAL_PREDECESSOR_REJECTED" } },
    ]);
    const active = await context.children.list(request(context, "/child-profiles"), context.householdId);
    expect((await active.json()).data.childProfiles).toMatchObject([{ id: context.childId, archivedAt: null, availableStars: 0 }]);
  });

  it("independently enforces ownership for lifecycle reads, commands and foreign Child Profile identifiers", async () => {
    const owner = await createContext();
    const outsider = await createContext();
    const foreign = { ...owner, cookie: outsider.cookie };
    const archive = command("CHILD_PROFILE_ARCHIVE", { childProfileId: owner.childId });
    const restore = command("CHILD_PROFILE_RESTORE", { childProfileId: owner.childId });
    const deletion = command("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household" });
    expect((await process(foreign, [archive])).status).toBe(404);
    expect((await process(foreign, [restore])).status).toBe(404);
    expect((await process(foreign, [deletion])).status).toBe(404);
    expect((await owner.children.list(request(foreign, "/child-profiles?includeArchived=true"), owner.householdId)).status).toBe(404);
    const swapped = await process(outsider, [archive, restore]);
    expect((await swapped.json()).data.outcomes).toMatchObject([
      { status: "REJECTED", error: { code: "CHILD_PROFILE_NOT_FOUND" } },
      { status: "REJECTED", error: { code: "CHILD_PROFILE_NOT_FOUND" } },
    ]);
    const active = await owner.children.list(request(owner, "/child-profiles"), owner.householdId);
    expect((await active.json()).data.childProfiles).toMatchObject([{ id: owner.childId, archivedAt: null }]);
  });

  it("publishes archive and restore through the shared opaque change cursor", async () => {
    const context = await createContext();
    const initial = await (await process(context, [command("STAR_AWARD", {
      childProfileId: context.childId, amount: 7, note: "Helped",
    })])).json();
    const archived = await process(context, [command("CHILD_PROFILE_ARCHIVE", { childProfileId: context.childId })]);
    const archiveResult = (await archived.json()).data.outcomes[0].result;
    const changes = await context.ledger.changes(request(context, `/changes?cursor=${encodeURIComponent(initial.data.cursor)}`), context.householdId);
    const archivedChange = (await changes.json()).data;
    expect(archivedChange.changes).toMatchObject([{
      type: "COMMAND_ACCEPTED", commandType: "CHILD_PROFILE_ARCHIVE",
      result: archiveResult,
    }]);
    await process(context, [command("CHILD_PROFILE_RESTORE", { childProfileId: context.childId })]);
    const restored = await context.ledger.changes(request(context, `/changes?cursor=${encodeURIComponent(archivedChange.cursor)}`), context.householdId);
    expect((await restored.json()).data.changes).toMatchObject([{
      type: "COMMAND_ACCEPTED", commandType: "CHILD_PROFILE_RESTORE",
      result: { data: { childProfile: { archivedAt: null, availableStars: 7 } } },
    }]);
  });

  it("serializes deletion against all direct write families and queued outcomes", async () => {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const context = await createContext(new Date(Date.now() - 14 * 86_400_000));
      const reward = command("CATALOG_REWARD_CREATE", { name: "Movie", price: 3 });
      const setup = await (await process(context, [
        reward,
        command("STAR_AWARD", { childProfileId: context.childId, amount: 20, note: "Before deletion" }),
        command("REDEMPTION_CREATE", { childProfileId: context.childId, catalogRewardId: reward.commandId }),
      ])).json();
      const entryId = setup.data.outcomes[1].result.data.ledgerEntry.id;
      const redemptionId = setup.data.outcomes[2].result.data.redemption.id;
      const responses = await Promise.all([
        context.catalog.create(request(context, "/catalog", { commandId: randomUUID(), name: "Another movie", price: 2 }), context.householdId),
        context.catalog.update(request(context, `/catalog/${reward.commandId}`, { commandId: randomUUID(), action: "SUSPEND" }), context.householdId, reward.commandId),
        context.redemptions.create(request(context, "/redemptions", { commandId: randomUUID(), childProfileId: context.childId, catalogRewardId: reward.commandId }), context.householdId),
        context.redemptions.fulfill(request(context, `/redemptions/${redemptionId}/fulfill`, { commandId: randomUUID() }), context.householdId, redemptionId),
        context.redemptions.cancel(request(context, `/redemptions/${redemptionId}/cancel`, { commandId: randomUUID(), reason: "Changed plans" }), context.householdId, redemptionId),
        context.purchases.create(request(context, "/purchase-contributions", { commandId: randomUUID(), childProfileId: context.childId, itemDescription: "Book", itemPriceMinorUnits: 100, starAmount: 1 }), context.householdId),
        context.ledger.correct(request(context, `/ledger-entries/${entryId}/corrections`, { commandId: randomUUID(), reason: "Wrong award" }), context.householdId, entryId),
        context.ledger.acknowledgeError(request(context, `/ledger-entries/${entryId}/error-acknowledgments`, { commandId: randomUUID(), reason: "Wrong award" }), context.householdId, entryId),
        context.bankDays.complete(request(context, `/bank-days/${context.childId}`, { commandId: randomUUID(), choice: "KEEP", acknowledgments }), context.householdId, context.childId),
        context.ledger.award(request(context, "/star-awards", { commandId: randomUUID(), childProfileId: context.childId, amount: 1, note: "Last award" }), context.householdId),
        context.children.create(request(context, "/child-profiles", { displayName: "Noah" }), context.householdId),
        context.households.update(new Request(request(context, "", { awardWarningThreshold: 30 }), { method: "PATCH" }), context.householdId),
        process(context, [command("CHILD_PROFILE_CREATE", { displayName: "Ava" })]),
        process(context, [command("HOUSEHOLD_DELETE", { confirmationName: "Rivera Household" })]),
      ]);
      for (const response of responses) expect([200, 201, 404, 409]).toContain(response.status);
      expect((await responses.at(-1)!.json()).data.outcomes[0].status).toBe("ACCEPTED");
      expect((await context.households.read(request(context, ""), context.householdId)).status).toBe(404);
      expect((await context.ledger.changes(request(context, "/changes"), context.householdId)).status).toBe(404);
      expect((await context.catalog.list(request(context, "/catalog"), context.householdId)).status).toBe(404);
    }
  });

  async function createContext(childCreatedAt = new Date()) {
    const email = `${randomUUID()}@example.com`;
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: database.db, delivery, baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const authentication = createAuthHandlers(auth);
    await authentication.requestCode(new Request("http://localhost/api/v1/auth/code", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email }),
    }));
    const signIn = await authentication.signIn(new Request("http://localhost/api/v1/auth/session", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ email, code: delivery.codeFor(email) }),
    }));
    const cookie = signIn.headers.get("set-cookie")!.split(";")[0];
    const households = createHouseholdHandlers(database.db, auth);
    const created = await households.create(new Request("http://localhost/api/v1/households", {
      method: "POST", headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        name: "Rivera Household", timeZone: "America/Los_Angeles", bankDay: "SATURDAY",
        currency: "USD", conversionRate: { stars: 3, minorUnits: 100 }, awardWarningThreshold: 25,
      }),
    }));
    const householdId = (await created.json()).data.household.id as string;
    const children = createChildProfileHandlers(database.db, auth, () => childCreatedAt);
    const child = await children.create(request({ cookie, householdId }, "/child-profiles", { displayName: "Mia" }), householdId);
    return {
      auth, cookie, householdId, households, children,
      childId: (await child.json()).data.childProfile.id as string,
      commands: createOfflineCommandHandlers(database.db, auth),
      ledger: createStarLedgerHandlers(database.db, auth),
      catalog: createCatalogHandlers(database.db, auth),
      redemptions: createRedemptionHandlers(database.db, auth),
      purchases: createPurchaseContributionHandlers(database.db, auth),
      bankDays: createBankDayHandlers(database.db, auth),
    };
  }
});

const acknowledgments = { starAwards: true, pendingRedemptions: true, balances: true, upcomingCatalogChanges: true };

function command(type: string, payload: object, causalPredecessorIds: string[] = []) {
  return { commandId: randomUUID(), type, payload, causalPredecessorIds };
}

function request(context: { cookie: string; householdId: string }, path: string, body?: unknown) {
  return new Request(`http://localhost/api/v1/households/${context.householdId}${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { cookie: context.cookie, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function process(
  context: { cookie: string; householdId: string; commands: ReturnType<typeof createOfflineCommandHandlers> },
  commands: ReturnType<typeof command>[],
) {
  return context.commands.process(request(context, "/commands", { commands }), context.householdId);
}
