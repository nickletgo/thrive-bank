import { afterEach, beforeEach, expect, it, vi } from "vitest";

const effects = vi.hoisted(() => [] as Array<() => unknown>);
vi.mock("react", () => ({ useEffect: (effect: () => unknown) => effects.push(effect) }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }), usePathname: () => "/home",
}));
vi.mock("../../src/app/home/history/ledger-cache", () => ({ retainHouseholdHistory: vi.fn() }));
vi.mock("../../src/app/home/device-session", () => ({
  assertDeviceSessionGeneration: vi.fn(),
  deviceSessionGeneration: () => null,
  DEVICE_SESSION_GENERATION_KEY: "session-generation",
}));
vi.mock("../../src/app/home/household-device", () => ({
  assertHouseholdActive: vi.fn(),
  isHouseholdRemoved: () => false,
  HOUSEHOLD_REMOVED_EVENT: "household-removed",
}));

const postMessage = vi.fn((
  _message: Record<string, string>,
  ports: Array<{ postMessage: (data: { ok: boolean }) => void }>,
) => ports[0].postMessage({ ok: true }));

beforeEach(() => {
  vi.resetModules();
  effects.length = 0;
  postMessage.mockClear();
  const active = { postMessage };
  vi.stubGlobal("navigator", {
    onLine: true,
    serviceWorker: {
      ready: new Promise(() => {}),
      controller: active,
      getRegistration: async () => ({ active }),
    },
  });
  vi.stubGlobal("window", { location: new URL("https://thrive.test/home?household=household") });
  vi.stubGlobal("document", { scripts: [], querySelectorAll: () => [] });
  vi.stubGlobal("MessageChannel", class {
    port1 = { onmessage: undefined as ((event: { data: unknown }) => void) | undefined };
    port2 = { postMessage: (data: unknown) => queueMicrotask(() => this.port1.onmessage?.({ data })) };
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function finishesThisTurn(operation: Promise<unknown>) {
  return Promise.race([
    operation.then(() => true),
    new Promise<boolean>((resolve) => setImmediate(() => resolve(false))),
  ]);
}

it.each([true, false])("caches through an active worker without awaiting ready again (controlled=%s)", async (controlled) => {
  const cache = await import("../../src/app/home/authorized-household-cache");
  if (!controlled) Object.defineProperty(navigator.serviceWorker, "controller", { value: null });
  cache.AuthorizedGuardianCacheScope({ guardianId: "guardian", generation: null });
  effects[1]();
  const snapshot = cache.cacheAuthorizedHouseholdView({ guardianId: "guardian", householdId: "household" });
  void snapshot.catch(() => {});
  try {
    expect(await finishesThisTurn(snapshot)).toBe(true);
    expect(postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ type: "CACHE_AUTHORIZED_HOUSEHOLD" }),
      expect.any(Array),
    );
    expect(postMessage.mock.calls.map(([message]) => message.type))
      .toEqual(["SET_AUTHORIZED_GUARDIAN", "CACHE_AUTHORIZED_HOUSEHOLD"]);
  } finally {
    await cache.stopAuthorizedHouseholdCaching();
  }
});

it("cancels a queued Guardian setup as well as a snapshot waiting for worker activation", async () => {
  const cache = await import("../../src/app/home/authorized-household-cache");
  const snapshot = cache.cacheAuthorizedHouseholdView({ guardianId: "guardian", householdId: "household" });
  void snapshot.catch(() => {});
  cache.AuthorizedGuardianCacheScope({ guardianId: "guardian", generation: null });
  effects[1]();
  await Promise.resolve();

  expect(await finishesThisTurn(cache.stopAuthorizedHouseholdCaching())).toBe(true);
  expect(postMessage).not.toHaveBeenCalled();
});

it.each([true, false])("removes a Household without waiting for ready again (controlled=%s)", async (controlled) => {
  const cache = await import("../../src/app/home/authorized-household-cache");
  if (!controlled) Object.defineProperty(navigator.serviceWorker, "controller", { value: null });
  const snapshot = cache.cacheAuthorizedHouseholdView({ guardianId: "guardian", householdId: "household" });
  void snapshot.catch(() => {});
  await Promise.resolve();

  expect(await finishesThisTurn(cache.removeAuthorizedHouseholdCache("guardian", "household"))).toBe(true);
  expect(postMessage).toHaveBeenCalledWith(
    { type: "REMOVE_AUTHORIZED_HOUSEHOLD", guardianId: "guardian", householdId: "household" },
    expect.any(Array),
  );
});

it("allows fresh caching after older queued work has been cancelled", async () => {
  const cache = await import("../../src/app/home/authorized-household-cache");
  const pending = cache.cacheAuthorizedHouseholdView({ guardianId: "guardian", householdId: "household" });
  void pending.catch(() => {});
  await Promise.resolve();
  await cache.stopAuthorizedHouseholdCaching();
  Object.defineProperty(navigator.serviceWorker, "ready", {
    value: Promise.resolve({ active: { postMessage } }),
  });
  await cache.cacheAuthorizedHouseholdView({ guardianId: "guardian", householdId: "household" });
  expect(postMessage.mock.calls.map(([message]) => message.type)).toEqual(["CACHE_AUTHORIZED_HOUSEHOLD"]);
});
