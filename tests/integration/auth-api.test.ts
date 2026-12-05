import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createAuth } from "@/server/auth/auth";
import { createAuthHandlers } from "@/server/auth/http";
import { FakeEmailCodeDelivery } from "@/../tests/support/fake-email-code-delivery";
import { startTestDatabase } from "@/../tests/support/postgres";

describe("Guardian authentication REST interface", () => {
  let testDatabase: Awaited<ReturnType<typeof startTestDatabase>>;

  beforeAll(async () => {
    testDatabase = await startTestDatabase();
  });

  afterAll(async () => {
    await testDatabase.stop();
  });

  it("requests a passwordless sign-in code through the email adapter", async () => {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const handlers = createAuthHandlers(auth);

    const response = await handlers.requestCode(
      new Request("http://localhost:3000/api/v1/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "guardian@example.com" }),
      }),
    );

    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({
      data: { status: "code_sent" },
    });
    expect(delivery.messages).toHaveLength(1);
    expect(delivery.messages[0]).toMatchObject({
      email: "guardian@example.com",
      expiresInMinutes: 5,
    });
    expect(delivery.messages[0]?.code).toMatch(/^\d{6}$/);
  });

  it("uses a valid code once to create a Guardian session", async () => {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const handlers = createAuthHandlers(auth);
    const email = "signed-in-guardian@example.com";

    await handlers.requestCode(
      new Request("http://localhost:3000/api/v1/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
    );

    const response = await handlers.signIn(
      new Request("http://localhost:3000/api/v1/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: delivery.codeFor(email) }),
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        guardian: {
          id: expect.any(String),
        },
      },
    });
    expect(response.headers.get("set-cookie")).toContain(
      "better-auth.session_token=",
    );
    expect(response.headers.get("set-cookie")).not.toContain(
      delivery.codeFor(email),
    );
  });

  it("returns an explicit error for an invalid code", async () => {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const handlers = createAuthHandlers(auth);
    const email = "invalid-code@example.com";

    await handlers.requestCode(
      new Request("http://localhost:3000/api/v1/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
    );
    const response = await handlers.signIn(
      new Request("http://localhost:3000/api/v1/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: "000000" }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "AUTH_CODE_INVALID",
        message: "That sign-in code is invalid.",
      },
    });
  });

  it("rejects a sign-in code after it has been used", async () => {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const handlers = createAuthHandlers(auth);
    const email = "single-use-code@example.com";
    const signInRequest = (code: string) =>
      new Request("http://localhost:3000/api/v1/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code }),
      });

    await handlers.requestCode(
      new Request("http://localhost:3000/api/v1/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
    );
    const code = delivery.codeFor(email);
    expect(code).toBeDefined();

    expect((await handlers.signIn(signInRequest(code!))).status).toBe(200);
    const reused = await handlers.signIn(signInRequest(code!));

    expect(reused.status).toBe(400);
    await expect(reused.json()).resolves.toMatchObject({
      error: { code: "AUTH_CODE_INVALID" },
    });
  });

  it("returns an explicit error for an expired code", async () => {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
      codeExpiresInSeconds: 1,
    });
    const handlers = createAuthHandlers(auth);
    const email = "expired-code@example.com";

    await handlers.requestCode(
      new Request("http://localhost:3000/api/v1/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 1_100));

    const response = await handlers.signIn(
      new Request("http://localhost:3000/api/v1/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: delivery.codeFor(email) }),
      }),
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "AUTH_CODE_EXPIRED",
        message: "That sign-in code has expired. Request a new code.",
      },
    });
  });

  it("rejects unauthenticated access to protected Guardian data", async () => {
    const auth = createAuth({
      db: testDatabase.db,
      delivery: new FakeEmailCodeDelivery(),
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const handlers = createAuthHandlers(auth);

    const response = await handlers.guardian(
      new Request("http://localhost:3000/api/v1/guardian"),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: {
        code: "AUTH_REQUIRED",
        message: "Sign in to continue.",
      },
    });
  });

  it("authorizes protected Guardian data with a server session", async () => {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const handlers = createAuthHandlers(auth);
    const email = "protected-access@example.com";

    await handlers.requestCode(
      new Request("http://localhost:3000/api/v1/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
    );
    const signIn = await handlers.signIn(
      new Request("http://localhost:3000/api/v1/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: delivery.codeFor(email) }),
      }),
    );
    const sessionCookie = signIn.headers.get("set-cookie")?.split(";")[0];
    expect(sessionCookie).toBeDefined();

    const response = await handlers.guardian(
      new Request("http://localhost:3000/api/v1/guardian", {
        headers: { cookie: sessionCookie! },
      }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { guardian: { id: expect.any(String) } },
    });
  });

  it("signs out by ending the server session", async () => {
    const delivery = new FakeEmailCodeDelivery();
    const auth = createAuth({
      db: testDatabase.db,
      delivery,
      baseURL: "http://localhost:3000",
      secret: "test-secret-with-at-least-thirty-two-characters",
    });
    const handlers = createAuthHandlers(auth);
    const email = "sign-out@example.com";

    await handlers.requestCode(
      new Request("http://localhost:3000/api/v1/auth/code", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email }),
      }),
    );
    const signIn = await handlers.signIn(
      new Request("http://localhost:3000/api/v1/auth/session", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, code: delivery.codeFor(email) }),
      }),
    );
    const sessionCookie = signIn.headers.get("set-cookie")?.split(";")[0];
    expect(sessionCookie).toBeDefined();

    const signOut = await handlers.signOut(
      new Request("http://localhost:3000/api/v1/auth/session", {
        method: "DELETE",
        headers: { cookie: sessionCookie! },
      }),
    );

    expect(signOut.status).toBe(204);
    expect(signOut.headers.get("set-cookie")).toContain(
      "better-auth.session_token=",
    );
    const protectedResponse = await handlers.guardian(
      new Request("http://localhost:3000/api/v1/guardian", {
        headers: { cookie: sessionCookie! },
      }),
    );
    expect(protectedResponse.status).toBe(401);
  });
});
