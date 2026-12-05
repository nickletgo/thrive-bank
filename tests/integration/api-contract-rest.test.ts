import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GET as openApi } from "@/app/api/openapi.json/route";
import type { Api, ApiMethod, ApiPath, ApiResponse } from "@/contracts/api";
import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createBankDayHandlers } from "@/server/bank-days/http";
import { createCatalogHandlers } from "@/server/catalog/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { createHouseholdHandlers } from "@/server/households/http";
import { createOfflineCommandHandlers } from "@/server/offline-commands/http";
import { createBrowserDiagnosticHandler } from "@/server/observability/http";
import { createProductEventHandlers } from "@/server/product-events/http";
import { createPurchaseContributionHandlers } from "@/server/purchase-contributions/http";
import { createRedemptionHandlers } from "@/server/redemptions/http";
import { createStarAwardPresetHandlers } from "@/server/star-award-presets/http";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import { FakeEmailCodeDelivery } from "../support/fake-email-code-delivery";
import { startTestDatabase } from "../support/postgres";
import { publishedSchema } from "./api-contract-validator";

const household = "/api/v1/households/{householdId}";
const profiles = `${household}/child-profiles`;
const catalog = `${household}/catalog`;
const awards = `${household}/star-awards`;
const presets = `${profiles}/{childProfileId}/star-award-presets`;
const preset = `${presets}/{presetId}`;
const redemptions = `${household}/redemptions`;
const correction = `${household}/ledger-entries/{ledgerEntryId}/corrections`;
const acknowledgment = `${household}/ledger-entries/{ledgerEntryId}/error-acknowledgments`;
const contribution = `${household}/purchase-contributions`;
const bankDay = `${household}/bank-days/{childProfileId}`;
const commands = `${household}/commands`;
const changes = `${household}/changes`;
type OperationKey = { [Path in ApiPath]: `${keyof Api[Path] & string} ${Path}` }[ApiPath];
type Status<Path extends ApiPath, Method extends ApiMethod<Path>> =
  Api[Path][Method] extends { responses: infer Responses } ? keyof Responses & number : never;

describe("REST responses conform to the published contract against PostgreSQL", () => {
  let database: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => { database = await startTestDatabase(); });
  afterAll(async () => { await database?.stop(); });

  it("validates every resource, replay, lifecycle result and rejection against the delivered JSON schemas", async () => {
    const document = await openApi().json();
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: database.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "contract-test-secret-at-least-thirty-two-characters",
    });
    const authentication = createAuthHandlers(auth);
    const diagnostic = createBrowserDiagnosticHandler(auth, {
      environment: "production",
      dsn: "https://0123456789abcdef0123456789abcdef@collector.invalid/42",
      fetch: async () => new Response(null, { status: 200 }),
    });
    const households = createHouseholdHandlers(database.db, auth);
    const children = createChildProfileHandlers(database.db, auth);
    const rewards = createCatalogHandlers(database.db, auth);
    const ledger = createStarLedgerHandlers(database.db, auth);
    const awardPresets = createStarAwardPresetHandlers(database.db, auth);
    const redemption = createRedemptionHandlers(database.db, auth);
    const purchases = createPurchaseContributionHandlers(database.db, auth);
    const reviewTime = new Date(Date.now() + 8 * 86_400_000);
    const reviews = createBankDayHandlers(database.db, auth, () => reviewTime);
    const offline = createOfflineCommandHandlers(database.db, auth);
    const events = createProductEventHandlers(database.db, auth);
    const ids = { householdId: "", childProfileId: "", rewardId: "", redemptionId: "", ledgerEntryId: "", presetId: "" };
    let cookie = "";
    const covered = new Set<OperationKey>();
    const handlers = {
      "post /api/v1/auth/code": authentication.requestCode,
      "post /api/v1/auth/session": authentication.signIn,
      "delete /api/v1/auth/session": authentication.signOut,
      "get /api/v1/guardian": authentication.guardian,
      "post /api/v1/diagnostics": diagnostic,
      "get /api/v1/households": households.list,
      "post /api/v1/households": households.create,
      [`get ${household}`]: (request) => households.read(request, ids.householdId),
      [`patch ${household}`]: (request) => households.update(request, ids.householdId),
      [`get ${profiles}`]: (request) => children.list(request, ids.householdId),
      [`post ${profiles}`]: (request) => children.create(request, ids.householdId),
      [`get ${catalog}`]: (request) => rewards.list(request, ids.householdId),
      [`post ${catalog}`]: (request) => rewards.create(request, ids.householdId),
      [`patch ${catalog}/{rewardId}`]: (request) => rewards.update(request, ids.householdId, ids.rewardId),
      [`post ${awards}`]: (request) => ledger.award(request, ids.householdId),
      [`get ${presets}`]: (request) => awardPresets.list(request, ids.householdId, ids.childProfileId),
      [`post ${presets}`]: (request) => awardPresets.create(request, ids.householdId, ids.childProfileId),
      [`patch ${preset}`]: (request) => awardPresets.update(request, ids.householdId, ids.childProfileId, ids.presetId),
      [`get ${profiles}/{childProfileId}/ledger`]: (request) => ledger.ledger(request, ids.householdId, ids.childProfileId),
      [`post ${correction}`]: (request) => ledger.correct(request, ids.householdId, ids.ledgerEntryId),
      [`post ${acknowledgment}`]: (request) => ledger.acknowledgeError(request, ids.householdId, ids.ledgerEntryId),
      [`get ${redemptions}`]: (request) => redemption.list(request, ids.householdId),
      [`post ${redemptions}`]: (request) => redemption.create(request, ids.householdId),
      [`post ${redemptions}/{redemptionId}/fulfill`]: (request) => redemption.fulfill(request, ids.householdId, ids.redemptionId),
      [`post ${redemptions}/{redemptionId}/cancel`]: (request) => redemption.cancel(request, ids.householdId, ids.redemptionId),
      [`post ${contribution}`]: (request) => purchases.create(request, ids.householdId),
      [`get ${bankDay}`]: (request) => reviews.read(request, ids.householdId, ids.childProfileId),
      [`post ${bankDay}`]: (request) => reviews.complete(request, ids.householdId, ids.childProfileId),
      [`get ${changes}`]: (request) => ledger.changes(request, ids.householdId),
      [`post ${commands}`]: (request) => offline.process(request, ids.householdId),
      [`get ${household}/product-events`]: (request) => events.summary(request, ids.householdId),
    } satisfies Record<OperationKey, (request: Request) => Promise<Response>>;

    async function call<const Path extends ApiPath, const Method extends ApiMethod<Path>, const Code extends Status<Path, Method>>(
      path: Path,
      method: Method,
      status: Code,
      body?: unknown,
      query = "",
    ): Promise<ApiResponse<Path, Method, Code>> {
      const operation = document.paths[path][method];
      const key = `${String(method)} ${path}` as OperationKey;
      const url = path.replace(/\{(\w+)\}/g, (_, name: keyof typeof ids) => ids[name]) + query;
      if (body !== undefined && status < 400) {
        const parsed = publishedSchema(operation.requestBody.content["application/json"].schema).safeParse(body);
        expect(parsed.success, `${key} request ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
      }
      const response = await handlers[key](new Request(`http://localhost:3000${url}`, {
        method: String(method).toUpperCase(),
        headers: { cookie, "content-type": "application/json" },
        ...(body !== undefined && { body: JSON.stringify(body) }),
      }));
      expect(response.status, key).toBe(status);
      if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie")!.split(";")[0];
      const schema = operation.responses[status];
      if (status === 204) {
        expect(schema.content).toBeUndefined();
        expect(await response.text()).toBe("");
        covered.add(key);
        return undefined as ApiResponse<Path, Method, Code>;
      }
      const value = await response.json();
      const validator = publishedSchema(schema.content["application/json"].schema);
      const parsed = validator.safeParse(value);
      expect(parsed.success, `${key} response ${JSON.stringify(parsed.error?.issues)}`).toBe(true);
      expect(validator.safeParse({ data: {} }).success, `${key} required fields`).toBe(false);
      if (response.ok) covered.add(key);
      return parsed.data as ApiResponse<Path, Method, Code>;
    }

    const email = "rest-contract@example.com";
    await call("/api/v1/auth/code", "post", 202, { email });
    await call("/api/v1/auth/session", "post", 200, { email, code: delivery.codeFor(email) });
    await call("/api/v1/guardian", "get", 200);
    await call("/api/v1/diagnostics", "post", 202, { type: "TypeError" });
    const unavailableDiagnostic = await createBrowserDiagnosticHandler(auth, { environment: "test" })(
      new Request("http://localhost:3000/api/v1/diagnostics", {
        method: "POST",
        headers: { cookie, "content-type": "application/json" },
        body: JSON.stringify({ type: "TypeError" }),
      }),
    );
    expect(unavailableDiagnostic.status).toBe(503);
    const unavailableBody = await unavailableDiagnostic.json();
    expect(unavailableBody).toEqual({
      error: { code: "DIAGNOSTIC_UNAVAILABLE", message: "Production error reporting is unavailable." },
    });
    expect(publishedSchema(document.paths["/api/v1/diagnostics"].post.responses["503"]
      .content["application/json"].schema).safeParse(unavailableBody).success).toBe(true);
    const created = await call("/api/v1/households", "post", 201, {
      name: "Rivera Household", timeZone: "UTC", bankDay: "SUNDAY", currency: "USD",
      conversionRate: { stars: 3, minorUnits: 100 }, awardWarningThreshold: 100,
    });
    ids.householdId = created.data.household.id;
    await call("/api/v1/households", "get", 200);
    await call(household, "get", 200);
    await call(household, "patch", 200, { awardWarningThreshold: 1000 });
    ids.childProfileId = (await call(profiles, "post", 201, { displayName: "  Mia  " })).data.childProfile.id;
    await call(profiles, "get", 200, undefined, "?includeArchived=true");
    const presetNote = "Finish an online lesson";
    ids.presetId = (await call(presets, "post", 201, { amount: 3, note: presetNote })).data.preset.id;
    await call(preset, "patch", 200, { amount: 4, note: presetNote });
    await call(presets, "get", 200);
    const miaId = ids.childProfileId;
    const leoId = (await call(profiles, "post", 201, { displayName: "Leo" })).data.childProfile.id;
    const createPreset = { id: randomUUID(), amount: 3, note: "Read a chapter" };
    const savedPreset = (await call(presets, "post", 201, createPreset)).data.preset;
    expect(savedPreset).toEqual(createPreset);
    expect((await call(presets, "post", 200, createPreset)).data.preset).toEqual(savedPreset);
    ids.presetId = savedPreset.id;
    await call(preset, "patch", 400, createPreset);
    const revised = (await call(preset, "patch", 200, { amount: 5, note: createPreset.note })).data.preset;
    expect((await call(presets, "post", 200, createPreset)).data.preset).toEqual(revised);
    ids.childProfileId = leoId;
    await call(presets, "post", 404, createPreset);
    expect((await call(presets, "get", 200)).data.presets).toEqual([]);
    ids.childProfileId = miaId;
    expect((await call(presets, "get", 200)).data.presets).toEqual(expect.arrayContaining([revised]));
    const awardBody = { commandId: randomUUID(), childProfileId: ids.childProfileId, amount: 100, note: "Helped in the garden" };
    const award = await call(awards, "post", 201, awardBody);
    expect((await call(awards, "post", 200, awardBody)).data).toEqual(award.data);
    ids.ledgerEntryId = award.data.ledgerEntry.id;
    const rewardBody = { commandId: randomUUID(), name: "Movie night", price: 10 };
    ids.rewardId = (await call(catalog, "post", 201, rewardBody)).data.catalogReward.id;
    await call(catalog, "post", 200, rewardBody);
    await call(`${catalog}/{rewardId}`, "patch", 200, {
      commandId: randomUUID(), action: "CHANGE_PRICE", price: 12,
    });
    await call(catalog, "get", 200);
    const reservationBody = { commandId: randomUUID(), childProfileId: ids.childProfileId, catalogRewardId: ids.rewardId };
    ids.redemptionId = (await call(redemptions, "post", 201, reservationBody)).data.redemption.id;
    await call(redemptions, "post", 200, reservationBody);
    await call(redemptions, "get", 200, undefined, `?status=PENDING&childProfileId=${ids.childProfileId}`);
    await call(`${redemptions}/{redemptionId}/fulfill`, "post", 200, { commandId: randomUUID(), note: "Enjoyed together" });
    await call(acknowledgment, "post", 201, { commandId: randomUUID(), reason: "Adult recording mistake after delivery" });
    ids.redemptionId = (await call(redemptions, "post", 201, {
      ...reservationBody, commandId: randomUUID(),
    })).data.redemption.id;
    await call(`${redemptions}/{redemptionId}/cancel`, "post", 200, { commandId: randomUUID(), reason: "Changed plans" });
    const mistaken = await call(awards, "post", 201, {
      ...awardBody, commandId: randomUUID(), amount: 5, note: "Duplicate award",
    });
    ids.ledgerEntryId = mistaken.data.ledgerEntry.id;
    await call(correction, "post", 201, { commandId: randomUUID(), reason: "Recorded twice" });
    const purchase = { commandId: randomUUID(), childProfileId: ids.childProfileId, itemDescription: "Book", itemPriceMinorUnits: 500, starAmount: 3 };
    await call(contribution, "post", 201, purchase);
    await call(contribution, "post", 200, purchase);
    await call(bankDay, "get", 200);
    const completion = {
      commandId: randomUUID(), choice: "KEEP",
      acknowledgments: { starAwards: true, pendingRedemptions: true, balances: true, upcomingCatalogChanges: true },
    };
    await call(bankDay, "post", 201, completion);
    await call(bankDay, "post", 200, completion);
    await call(`${profiles}/{childProfileId}/ledger`, "get", 200);
    await call(`${household}/product-events`, "get", 200);

    for (const [key, handler] of Object.entries(handlers)) {
      const [method, path] = key.split(" ");
      if (method !== "post" && method !== "patch") continue;
      const operation = document.paths[path][method];
      expect(publishedSchema(operation.requestBody.content["application/json"].schema).safeParse({}).success, key).toBe(false);
      const url = path.replace(/\{(\w+)\}/g, (_, name: keyof typeof ids) => ids[name]);
      const response = await handler(new Request(`http://localhost:3000${url}`, {
        method: method.toUpperCase(), headers: { cookie, "content-type": "application/json" }, body: "{}",
      }));
      expect(response.status, `${key} rejects missing required fields`).toBe(400);
      expect(publishedSchema(operation.responses["400"].content["application/json"].schema)
        .safeParse(await response.json()).success, `${key} error envelope`).toBe(true);
    }

    const profileCommandId = randomUUID();
    const profileCommand = {
      commands: [{ commandId: profileCommandId, type: "CHILD_PROFILE_CREATE", causalPredecessorIds: [], payload: { displayName: "Noah" } }],
    };
    await call(commands, "post", 200, profileCommand);
    await call(commands, "post", 200, profileCommand);
    const archiveId = randomUUID();
    await call(commands, "post", 200, { commands: [
      { commandId: archiveId, type: "CHILD_PROFILE_ARCHIVE", causalPredecessorIds: [profileCommandId], payload: { childProfileId: profileCommandId } },
      { commandId: randomUUID(), type: "CHILD_PROFILE_RESTORE", causalPredecessorIds: [archiveId], payload: { childProfileId: profileCommandId } },
      { commandId: randomUUID(), type: "CHILD_PROFILE_ARCHIVE", causalPredecessorIds: [], payload: { childProfileId: randomUUID() } },
    ] });
    const page = await call(changes, "get", 200);
    expect(page.data.changes.some((change) => change.type === "COMMAND_ACCEPTED")).toBe(true);
    expect(page.data.ledgerChanges.length).toBeGreaterThan(0);
    await call(changes, "get", 200, undefined, `?cursor=${encodeURIComponent(page.data.cursor)}`);
    const deletion = { commands: [{
      commandId: randomUUID(), type: "HOUSEHOLD_DELETE", causalPredecessorIds: [],
      payload: { confirmationName: "Rivera Household" },
    }] };
    const deleted = await call(commands, "post", 200, deletion);
    expect(deleted.data.outcomes[0]).toMatchObject({
      status: "ACCEPTED", result: { data: { deletedHouseholdId: ids.householdId } },
    });
    await call(commands, "post", 200, deletion);
    await call("/api/v1/auth/session", "delete", 204);
    expect([...covered].sort()).toEqual(Object.keys(handlers).sort());
  }, 30_000);
});
