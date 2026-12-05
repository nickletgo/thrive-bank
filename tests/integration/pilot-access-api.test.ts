import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { ResendEmailCodeDelivery } from "@/server/auth/email-delivery";
import { createHouseholdHandlers } from "@/server/households/http";
import { FakeEmailCodeDelivery } from "../support/fake-email-code-delivery";
import { startTestDatabase } from "../support/postgres";

describe("invite-only Guardian access", () => {
  let database: Awaited<ReturnType<typeof startTestDatabase>>;
  beforeAll(async () => { database = await startTestDatabase(); });
  afterAll(async () => { await database.stop(); });

  function context(invitedEmails?: readonly string[]) {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: database.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "pilot-test-secret-with-at-least-thirty-two-characters",
      invitedEmails,
    });
    return { delivery, auth, handlers: createAuthHandlers(auth) };
  }

  function post(path: string, body: unknown) {
    return new Request(`http://localhost:3000/api/v1/auth/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("rejects an uninvited email without sending a sign-in code", async () => {
    const { handlers, delivery } = context(["invited@example.com"]);
    const response = await handlers.requestCode(post("code", { email: "other@example.com" }));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: {
        code: "PILOT_INVITATION_REQUIRED",
        message: "This review build is invite-only. Use your invited Guardian email.",
      },
    });
    expect(delivery.messages).toEqual([]);
  });

  it("rejects a previously issued code after the Guardian invitation is removed", async () => {
    const email = "removed-before-sign-in@example.com";
    const invited = context([email]);
    await invited.handlers.requestCode(post("code", { email }));
    const removed = context([]);
    const response = await removed.handlers.signIn(post("session", {
      email, code: invited.delivery.codeFor(email),
    }));
    expect(response.status).toBe(403);
    expect(response.headers.has("set-cookie")).toBe(false);
    expect(await response.json()).toMatchObject({ error: { code: "PILOT_INVITATION_REQUIRED" } });
  });

  it("denies an existing session on all protected resources after invite removal", async () => {
    const email = "session-removal@example.com";
    const invited = context([email.toUpperCase()]);
    expect((await invited.handlers.requestCode(post("code", { email }))).status).toBe(202);
    const signedIn = await invited.handlers.signIn(post("session", {
      email, code: invited.delivery.codeFor(email),
    }));
    expect(signedIn.status).toBe(200);
    const cookie = signedIn.headers.get("set-cookie")!.split(";")[0];
    const request = () => new Request("http://localhost:3000/api/v1/households", {
      headers: { cookie },
    });
    expect((await createHouseholdHandlers(database.db, invited.auth).list(request())).status).toBe(200);
    const removed = context([]);
    const response = await createHouseholdHandlers(database.db, removed.auth).list(request());
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ error: { code: "AUTH_REQUIRED" } });
    expect((await removed.handlers.guardian(request())).status).toBe(401);
  });

  it("fails closed in production when the invite allowlist is missing", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PILOT_INVITED_EMAILS", undefined);
    try {
      const { handlers, delivery } = context();
      const response = await handlers.requestCode(post("code", { email: "not-invited@example.com" }));
      expect(response.status).toBe(403);
      expect(delivery.messages).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("returns a safe delivery failure without logging email or code content", async () => {
    const output: unknown[][] = [];
    const errors = vi.spyOn(console, "error").mockImplementation((...args) => { output.push(args); });
    const warnings = vi.spyOn(console, "warn").mockImplementation((...args) => { output.push(args); });
    vi.stubGlobal("fetch", async () => Response.json({
      name: "validation_error",
      message: "private@example.com 123456 email-content",
    }, { status: 422 }));
    try {
      const auth = createAuth({
        db: database.db,
        delivery: new ResendEmailCodeDelivery("re_local_test_only", "Thrive Bank <sign-in@example.com>"),
        baseURL: "http://localhost:3000",
        secret: "pilot-test-secret-with-at-least-thirty-two-characters",
        invitedEmails: ["private@example.com"],
      });
      const response = await createAuthHandlers(auth).requestCode(post("code", { email: "private@example.com" }));
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({
        error: { code: "EMAIL_DELIVERY_FAILED", message: "Your sign-in code could not be sent. Try again shortly." },
      });
      const logged = JSON.stringify(output);
      expect(logged).not.toContain("private@example.com");
      expect(logged).not.toContain("123456");
      expect(logged).not.toContain("email-content");
    } finally {
      vi.unstubAllGlobals();
      errors.mockRestore();
      warnings.mockRestore();
    }
  });

  it("delivers a usable passwordless code through the Resend transport", async () => {
    let deliveredText = "";
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api.resend.com/emails");
      expect(init.method).toBe("POST");
      const body = JSON.parse(String(init.body));
      expect(body).toMatchObject({
        from: "Thrive Bank <sign-in@example.com>",
        to: "transport@example.com",
        subject: "Your Thrive Bank sign-in code",
      });
      deliveredText = body.text;
      return Response.json({ id: "synthetic-delivery-id" });
    });
    try {
      const auth = createAuth({
        db: database.db,
        delivery: new ResendEmailCodeDelivery("re_local_test_only", "Thrive Bank <sign-in@example.com>"),
        baseURL: "http://localhost:3000",
        secret: "pilot-test-secret-with-at-least-thirty-two-characters",
        invitedEmails: ["transport@example.com"],
      });
      const handlers = createAuthHandlers(auth);
      expect((await handlers.requestCode(post("code", { email: "transport@example.com" }))).status).toBe(202);
      expect(deliveredText).toMatch(/^Your sign-in code is \d{6}\. It expires in 5 minutes\.$/);
      const code = deliveredText.match(/\d{6}/)![0];
      expect((await handlers.signIn(post("session", { email: "transport@example.com", code }))).status).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
