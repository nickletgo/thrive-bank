import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";

it("publishes different worker bytes when application code changes, without changing the worker template", async () => {
  const directory = await mkdtemp(join(tmpdir(), "thrive-worker-contract-"));
  try {
    await mkdir(join(directory, "src"));
    await mkdir(join(directory, "public"));
    const template = 'self.addEventListener("install", () => {});\n';
    await writeFile(join(directory, "src/service-worker.js"), template);
    await writeFile(join(directory, "src/page.tsx"), "export default function Page() { return 'First release'; }\n");
    await writeFile(join(directory, "next.config.ts"), "export default {};\n");
    await writeFile(join(directory, "package-lock.json"), "{}\n");
    const build = () => spawnSync(process.execPath, [resolve("scripts/build-service-worker.mjs")], {
      cwd: directory, encoding: "utf8",
    });
    expect(build().status).toBe(0);
    const first = await readFile(join(directory, "public/service-worker.js"), "utf8");
    await writeFile(join(directory, "src/page.tsx"), "export default function Page() { return 'New application release'; }\n");
    expect(build().status).toBe(0);
    const second = await readFile(join(directory, "public/service-worker.js"), "utf8");
    expect(second).not.toBe(first);
    expect(second).toMatch(/\/\/ Application release: [a-f0-9]{64}\n$/);
    expect(await readFile(join(directory, "src/service-worker.js"), "utf8")).toBe(template);
    expect(build().status).toBe(0);
    expect(await readFile(join(directory, "public/service-worker.js"), "utf8")).toBe(second);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("keeps the offline start document on Home when Manage warms its separate pages", async () => {
  const worker = await createWorkerCache();
  await worker.saveManage();
  expect(await worker.saved("/home")).toContain("<h1>Guardian Home</h1>");
  expect(await worker.saved("/home?household=household&tab=manage"))
    .toContain("<h1>Manage</h1>");
  expect(await worker.saved("/home/catalog?household=household")).toBeTruthy();
  expect(await worker.saved("/home/child-profiles?household=household")).toBeTruthy();
});

it("downloads shared development assets once per snapshot operation, not once per related page", async () => {
  const worker = await createWorkerCache();
  await worker.saveManage();
  expect(worker.assetRequests()).toBe(1);
  await worker.saveManage();
  expect(worker.assetRequests()).toBe(2);
});

it.each([
  { householdId: "household", status: 302, redirect: "https://thrive.test/home?notice=unavailable" },
  { householdId: "other", status: 200, redirect: null },
])("scopes deletion to the in-flight $householdId Household navigation", async ({
  householdId, status, redirect,
}) => {
  const worker = await createWorkerCache();
  await worker.saveManage();
  const held = worker.holdNavigation();
  const navigation = worker.navigate(`/home?household=${householdId}`);
  await held.started;
  try {
    await worker.removeHousehold();
  } finally {
    held.release();
  }
  const response = await navigation;
  expect(response.status).toBe(status);
  expect(response.headers.get("location")).toBe(redirect);
});

it("hydrates cached assets when network revalidation never responds", async () => {
  vi.useFakeTimers();
  try {
    const worker = await createWorkerCache();
    await worker.saveManage();
    worker.stallAssets();
    const response = worker.loadAsset();
    await vi.runAllTimersAsync();
    expect(await (await response).text()).toBe("application asset");
    expect(worker.assetRequests()).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

it("revalidates mutable assets while the network is responsive", async () => {
  const worker = await createWorkerCache();
  await worker.saveManage();
  expect(await (await worker.loadAsset()).text()).toBe("application asset");
  expect(worker.assetRequests()).toBe(2);
});

it("keeps the previous cached asset when revalidation stalls while its body is being stored", async () => {
  vi.useFakeTimers();
  try {
    const worker = await createWorkerCache();
    await worker.saveManage();
    worker.stallAssets("body");
    const response = worker.loadAsset();
    await vi.runAllTimersAsync();
    expect(await (await response).text()).toBe("application asset");
  } finally {
    vi.useRealTimers();
  }
});

it("does not turn explicit snapshot cancellation into a successful cached response", async () => {
  const worker = await createWorkerCache();
  await worker.saveManage();
  worker.stallAssets();
  const controller = new AbortController();
  const result = worker.loadAsset(controller.signal);
  const rejected = expect(result).rejects.toMatchObject({ name: "AbortError" });
  controller.abort();
  await rejected;
});

async function createWorkerCache() {
  const origin = "https://thrive.test";
  const stores = new Map<string, Map<string, Response>>();
  const key = (request: Request | string | URL) =>
    new URL(request instanceof Request ? request.url : String(request), origin).href;
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>();
    stores.set(name, store);
    return {
      match: async (request: Request | string) => store.get(key(request))?.clone(),
      put: async (request: Request | string, response: Response) => {
        const body = await response.arrayBuffer();
        store.set(key(request), new Response(body, {
          status: response.status, statusText: response.statusText, headers: response.headers,
        }));
      },
      delete: async (request: Request | string) => store.delete(key(request)),
      keys: async () => [...store.keys()].map((url) => new Request(url)),
    };
  };
  let onMessage: (event: {
    data: Record<string, string>;
    ports: { postMessage: (result: { ok: boolean }) => void }[];
    waitUntil: (operation: Promise<void>) => void;
  }) => void;
  let assetRequests = 0;
  let stalledAssetPhase: "headers" | "body" | undefined;
  let claimed = false;
  let heldNavigation: { started: () => void; released: Promise<void> } | undefined;
  const worker = runInNewContext(
    `${await readFile(resolve("src/service-worker.js"), "utf8")}\n({ navigationResponse, applicationAssetResponse });`, {
    Request, Response, URL, AbortController, DOMException, setTimeout, clearTimeout,
    self: {
      location: { origin },
      clients: { claim: async () => { claimed = true; } },
      addEventListener: (type: string, handler: typeof onMessage) => {
        if (type === "message") onMessage = handler;
      },
    },
    caches: {
      open,
      delete: async (name: string) => stores.delete(name),
      match: async (request: Request | string) => {
        for (const store of stores.values()) {
          const response = store.get(key(request));
          if (response) return response.clone();
        }
      },
    },
    fetch: async (request: Request | string, options?: { signal?: AbortSignal }) => {
      const url = new URL(key(request));
      if (request instanceof Request && request.headers.get("RSC") === "1" && heldNavigation) {
        heldNavigation.started();
        await heldNavigation.released;
      }
      if (url.pathname === "/api/v1/guardian") {
        return Response.json({ data: { guardian: { id: "guardian" } } });
      }
      if (url.pathname.startsWith("/_next/static/")) {
        assetRequests += 1;
        if (stalledAssetPhase === "headers") {
          return new Promise<Response>((_resolve, reject) => {
            const signal = options?.signal;
            if (signal?.aborted) reject(signal.reason);
            else signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        if (stalledAssetPhase === "body") {
          return new Response(new ReadableStream({
            start(controller) {
              const signal = options?.signal;
              if (signal?.aborted) controller.error(signal.reason);
              else signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true });
            },
          }), { headers: { "cache-control": "no-store" } });
        }
        return new Response("application asset", {
          headers: { "cache-control": "no-store" },
        });
      }
      expect(claimed).toBe(true);
      const heading = url.searchParams.get("tab") === "manage" ? "Manage" : "Guardian Home";
      const response = new Response(
        `<h1>${heading}</h1><script src="/_next/static/shared.js"></script>`,
      );
      Object.defineProperty(response, "url", { value: url.href });
      return response;
    },
  });
  async function sendMessage(data: Record<string, string>) {
    let operation: Promise<void> = Promise.resolve();
    let accepted = false;
    onMessage({
      data,
      ports: [{ postMessage: ({ ok }) => { accepted = ok; } }],
      waitUntil: (promise) => { operation = promise; },
    });
    await operation;
    expect(accepted).toBe(true);
  }
  return {
    assetRequests: () => assetRequests,
    stallAssets: (phase: "headers" | "body" = "headers") => { stalledAssetPhase = phase; },
    loadAsset: (signal?: AbortSignal): Promise<Response> =>
      worker.applicationAssetResponse(`${origin}/_next/static/shared.js`, signal),
    saved: async (url: string) =>
      (await (await open("thrive-bank-authorized-v1")).match(url))?.text(),
    holdNavigation: () => {
      let started!: () => void;
      let release!: () => void;
      const start = new Promise<void>((resolve) => { started = resolve; });
      const released = new Promise<void>((resolve) => { release = resolve; });
      heldNavigation = { started, released };
      return { started: start, release };
    },
    navigate: (url: string): Promise<Response> => {
      const destination = new URL(url, origin);
      return worker.navigationResponse(new Request(destination, { headers: { RSC: "1" } }), destination);
    },
    removeHousehold: () => sendMessage({
      type: "REMOVE_AUTHORIZED_HOUSEHOLD", guardianId: "guardian", householdId: "household",
    }),
    saveManage: () => sendMessage({
      type: "CACHE_AUTHORIZED_HOUSEHOLD",
      guardianId: "guardian",
      householdId: "household",
      url: "/home?household=household&tab=manage",
      assets: JSON.stringify([`${origin}/_next/static/shared.js`]),
    }),
  };
}
