import { expect, it, vi } from "vitest";
import { prepareBrowserServer } from "../../scripts/prepare-browser-server.mjs";

function fixture(rejectDeletion = false) {
  const calls: Array<{ path: string; method: string; cookie?: string }> = [];
  const request = vi.fn<typeof fetch>(async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const path = url.pathname;
    const method = options?.method ?? "GET";
    calls.push({
      path: `${path}${url.search}`, method,
      cookie: new Headers(options?.headers).get("cookie") ?? undefined,
    });
    if (path === "/api/v1/auth/code") return Response.json({});
    if (path === "/api/test/email-code") return Response.json({ code: "000000" });
    if (path === "/api/v1/auth/session") {
      if (method === "DELETE" && new Headers(options?.headers).get("origin") !== url.origin) {
        return new Response(null, { status: 403 });
      }
      return method === "DELETE"
        ? new Response(null, { status: 204 })
        : Response.json({}, { headers: { "set-cookie": "warmup=session; Path=/; HttpOnly" } });
    }
    if (path === "/api/v1/households") return Response.json({ data: { household: { id: "household" } } });
    if (path.endsWith("/child-profiles")) return Response.json({ data: { childProfile: { id: "child" } } });
    if (path.endsWith("/commands")) {
      return Response.json({ data: { outcomes: [{ status: rejectDeletion ? "REJECTED" : "ACCEPTED" }] } });
    }
    if (path.startsWith("/api/")) return Response.json({});
    if (path.startsWith("/_next/static/")) return new Response("prepared asset");
    return new Response('<script src="/_next/static/shared.js"></script><script src="https://outside.invalid/ignore.js"></script>');
  });
  return { calls, request };
}

it("prepares private routes and shared assets under one synthetic session, then removes its data", async () => {
  const { calls, request } = fixture();
  await prepareBrowserServer("http://127.0.0.1:3400", { fetch: request });
  expect(calls.filter(({ path }) => path.startsWith("/home")).map(({ path }) => path)).toEqual([
    "/home?household=household",
    "/home?household=household&tab=manage",
    "/home/catalog?household=household",
    "/home/child-profiles?household=household",
    "/home/history?household=household&child=child",
  ]);
  expect(calls.filter(({ path }) => path.startsWith("/home")).every(({ cookie }) => cookie === "warmup=session"))
    .toBe(true);
  expect(calls.filter(({ path }) => path === "/_next/static/shared.js")).toHaveLength(1);
  expect(request.mock.calls.every(([url]) => new URL(String(url)).origin === "http://127.0.0.1:3400")).toBe(true);
  expect(calls.slice(-2).map(({ path, method }) => `${method} ${path}`)).toEqual([
    "POST /api/v1/households/household/commands", "DELETE /api/v1/auth/session",
  ]);
});

it("refuses a non-loopback target before contacting it", async () => {
  const request = vi.fn();
  await expect(prepareBrowserServer("https://review.example.invalid", { fetch: request }))
    .rejects.toThrow("isolated loopback");
  expect(request).not.toHaveBeenCalled();
});

it("does not report preparation complete when a route fails or synthetic cleanup is rejected", async () => {
  await expect(prepareBrowserServer("http://127.0.0.1:3400", {
    fetch: async () => new Response("unavailable", { status: 503 }),
  })).rejects.toThrow("503");
  const { request } = fixture(true);
  await expect(prepareBrowserServer("http://127.0.0.1:3400", { fetch: request }))
    .rejects.toThrow("remove its synthetic Household");
});
