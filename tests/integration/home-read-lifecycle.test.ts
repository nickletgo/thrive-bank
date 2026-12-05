import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { auth, createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { createChildProfileHandlers } from "@/server/child-profiles/http";
import { database } from "@/server/db";
import { createHouseholdHandlers } from "@/server/households/http";
import { createOfflineCommandHandlers } from "@/server/offline-commands/http";
import { FakeEmailCodeDelivery } from "../support/fake-email-code-delivery";
import { startTestDatabase } from "../support/postgres";

let requestHeaders: Headers;
vi.mock("next/headers", () => ({ headers: async () => requestHeaders }));

describe("Home and History reads across Household and session lifecycle changes", () => {
  let fixture: Awaited<ReturnType<typeof startTestDatabase>>;
  let home: typeof import("@/app/home/page").default;
  let history: typeof import("@/app/home/history/page").default;
  let householdReads: typeof import("@/server/households/routes").householdHandlers;
  let children: typeof import("@/server/child-profiles/routes").childProfileHandlers;
  let bankDays: typeof import("@/server/bank-days/routes").bankDayHandlers;
  const originalDb = database.db;

  beforeAll(async () => {
    fixture = await startTestDatabase();
    database.db = fixture.db;
    home = (await import("@/app/home/page")).default;
    history = (await import("@/app/home/history/page")).default;
    householdReads = (await import("@/server/households/routes")).householdHandlers;
    children = (await import("@/server/child-profiles/routes")).childProfileHandlers;
    bankDays = (await import("@/server/bank-days/routes")).bankDayHandlers;
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    database.db = originalDb;
    await fixture.stop();
  });

  it("renders an unchanged authorized Household", async () => {
    const context = await createContext();
    await expect(render(context)).resolves.toBeDefined();
  });

  for (const change of ["archive", "delete", "sign-out"] as const) {
    it(`reloads authority when ${change} occurs after the Child Profiles read`, async () => {
      const context = await createContext();
      const list = children.list;
      vi.spyOn(children, "list").mockImplementationOnce(async (...args) => {
        const response = await list(...args);
        expect(response.status).toBe(200);
        expect((await response.clone().json()).data.childProfiles[0].archivedAt).toBeNull();
        await changeAuthority(context, change);
        return response;
      });
      const read = bankDays.read;
      const statuses: number[] = [];
      vi.spyOn(bankDays, "read").mockImplementation(async (...args) => {
        const response = await read(...args);
        statuses.push(response.status);
        return response;
      });
      await expect(render(context)).rejects.toMatchObject({
        digest: redirectDigest(change === "sign-out" ? "/" : `/home?household=${context.householdId}`),
      });
      expect(statuses).toContain(change === "sign-out" ? 401 : 404);

      if (change === "delete") {
        await expect(render(context)).rejects.toMatchObject({
          digest: redirectDigest("/home?notice=unavailable"),
        });
      } else if (change === "archive") {
        const readsBeforeReload = statuses.length;
        await expect(render(context)).resolves.toBeDefined();
        expect(statuses.slice(readsBeforeReload)).toEqual([]);
        const response = await list(new Request("http://localhost/?includeArchived=true", {
          headers: requestHeaders,
        }), context.householdId);
        expect((await response.json()).data.childProfiles[0].archivedAt).toEqual(expect.any(String));
      } else {
        await expect(render(context)).rejects.toMatchObject({ digest: redirectDigest("/") });
      }
    });
  }

  for (const change of ["delete", "sign-out"] as const) {
    it(`redirects when ${change} occurs before the Child Profiles read`, async () => {
      const context = await createContext();
      const list = children.list;
      vi.spyOn(children, "list").mockImplementationOnce(async (...args) => {
        await changeAuthority(context, change);
        return list(...args);
      });
      await expect(render(context)).rejects.toMatchObject({
        digest: redirectDigest(change === "sign-out" ? "/" : "/home?notice=unavailable"),
      });
    });
  }

  for (const boundary of ["children", "bank-days"] as const) {
    it(`does not hide an unexpected ${boundary} response`, async () => {
      const context = await createContext();
      const failure = new Response(null, { status: 503 });
      if (boundary === "children") vi.spyOn(children, "list").mockResolvedValueOnce(failure);
      else vi.spyOn(bankDays, "read").mockResolvedValueOnce(failure);
      await expect(render(context)).rejects.toThrow(
        boundary === "children"
          ? "The authorized Child Profiles could not be loaded."
          : "The authorized Bank Day review could not be loaded.",
      );
    });
  }

  it("does not turn a rejected Bank Day query into a redirect", async () => {
    const context = await createContext();
    const failure = new Error("Synthetic database failure");
    vi.spyOn(bankDays, "read").mockRejectedValueOnce(failure);
    await expect(render(context)).rejects.toBe(failure);
  });

  it("renders History for an unchanged authorized Household", async () => {
    const context = await createContext();
    await expect(renderHistory(context)).resolves.toBeDefined();
  });

  it("redirects History when sign-out occurs before its Household list read", async () => {
    const context = await createContext();
    const list = householdReads.list;
    vi.spyOn(householdReads, "list").mockImplementationOnce(async (...args) => {
      await changeAuthority(context, "sign-out");
      const response = await list(...args);
      expect(response.status).toBe(401);
      return response;
    });
    await expect(renderHistory(context)).rejects.toMatchObject({
      digest: redirectDigest("/"),
    });
  });

  for (const change of ["delete", "sign-out"] as const) {
    it(`redirects History when ${change} occurs before its Child Profile read`, async () => {
      const context = await createContext();
      const list = children.list;
      vi.spyOn(children, "list").mockImplementationOnce(async (...args) => {
        await changeAuthority(context, change);
        const response = await list(...args);
        expect(response.status).toBe(change === "sign-out" ? 401 : 404);
        return response;
      });
      await expect(renderHistory(context)).rejects.toMatchObject({
        digest: redirectDigest(change === "sign-out" ? "/" : "/home"),
      });
    });
  }

  for (const boundary of ["households", "children"] as const) {
    it(`does not hide an unexpected History ${boundary} response`, async () => {
      const context = await createContext();
      const failure = new Response(null, { status: 503 });
      if (boundary === "households") vi.spyOn(householdReads, "list").mockResolvedValueOnce(failure);
      else vi.spyOn(children, "list").mockResolvedValueOnce(failure);
      await expect(renderHistory(context)).rejects.toThrow(
        boundary === "households"
          ? "The authorized Households could not be loaded."
          : "The authorized Child Profiles could not be loaded.",
      );
    });
  }

  it("does not turn a rejected History Household query into a redirect", async () => {
    const context = await createContext();
    const failure = new Error("Synthetic database failure");
    vi.spyOn(householdReads, "list").mockRejectedValueOnce(failure);
    await expect(renderHistory(context)).rejects.toBe(failure);
  });

  it("keeps archived Child Profile History available", async () => {
    const context = await createContext();
    await changeAuthority(context, "archive");
    await expect(renderHistory(context)).resolves.toBeDefined();
  });

  function renderHistory(context: { householdId: string; childId: string }) {
    return history({
      searchParams: Promise.resolve({ household: context.householdId, child: context.childId }),
    });
  }

  function render(context: { householdId: string }) {
    return home({ searchParams: Promise.resolve({ household: context.householdId }) });
  }

  async function createContext() {
    const delivery = new FakeEmailCodeDelivery();
    const isolatedAuth = createAuth({
      db: fixture.db, delivery, baseURL: "http://localhost:3000",
      secret: "isolated-home-read-test-secret-not-for-deployment",
    });
    vi.spyOn(auth.api, "getSession").mockImplementation(isolatedAuth.api.getSession);
    const authentication = createAuthHandlers(isolatedAuth);
    const email = `home-read-${randomUUID()}@example.com`;
    await authentication.requestCode(jsonRequest("/api/v1/auth/code", { email }));
    const signIn = await authentication.signIn(jsonRequest("/api/v1/auth/session", {
      email, code: delivery.codeFor(email),
    }));
    expect(signIn.status).toBe(200);
    requestHeaders = new Headers({ cookie: signIn.headers.get("set-cookie")!.split(";")[0] });
    const households = createHouseholdHandlers(fixture.db, isolatedAuth);
    const response = await households.create(jsonRequest("/api/v1/households", {
      name: "Rivera Household", timeZone: "America/Los_Angeles", bankDay: "SATURDAY",
      currency: "USD", conversionRate: { stars: 3, minorUnits: 100 }, awardWarningThreshold: 25,
    }, requestHeaders));
    expect(response.status).toBe(201);
    const householdId = (await response.json()).data.household.id as string;
    const created = await createChildProfileHandlers(fixture.db, isolatedAuth).create(
      jsonRequest("/child-profiles", { displayName: "Mia" }, requestHeaders), householdId,
    );
    expect(created.status).toBe(201);
    return {
      householdId, childId: (await created.json()).data.childProfile.id as string,
      authentication, commands: createOfflineCommandHandlers(fixture.db, isolatedAuth),
    };
  }

  async function changeAuthority(
    context: Awaited<ReturnType<typeof createContext>>,
    change: "archive" | "delete" | "sign-out",
  ) {
    if (change === "sign-out") {
      const response = await context.authentication.signOut(new Request(
        "http://localhost:3000/api/v1/auth/session", { method: "DELETE", headers: requestHeaders },
      ));
      expect(response.status).toBe(204);
      return;
    }
    const response = await context.commands.process(jsonRequest("/commands", {
      commands: [{
        commandId: randomUUID(),
        type: change === "archive" ? "CHILD_PROFILE_ARCHIVE" : "HOUSEHOLD_DELETE",
        causalPredecessorIds: [],
        payload: change === "archive"
          ? { childProfileId: context.childId } : { confirmationName: "Rivera Household" },
      }],
    }, requestHeaders), context.householdId);
    expect((await response.json()).data.outcomes[0].status).toBe("ACCEPTED");
  }
});

function redirectDigest(path: string) {
  return `NEXT_REDIRECT;replace;${path};307;`;
}

function jsonRequest(path: string, body: unknown, headers?: Headers) {
  const requestHeaders = new Headers(headers);
  requestHeaders.set("content-type", "application/json");
  return new Request(`http://localhost:3000${path}`, {
    method: "POST", headers: requestHeaders, body: JSON.stringify(body),
  });
}
