const SHELL_CACHE = "thrive-bank-shell-v1";
const AUTHORIZED_CACHE = "thrive-bank-authorized-v1";
const AUTHORIZED_SESSION_CACHE = "thrive-bank-authorized-session-v1";
const ACTIVE_GUARDIAN_URL = "/__thrive-bank-active-guardian__";
const REMOVED_HOUSEHOLD_PREFIX = "/__thrive-bank-removed-household__/";
const ASSET_REVALIDATION_TIMEOUT_MS = 1_000;
const AUTHORIZED_PAGES = new Set([
  "/home", "/home/history", "/home/catalog", "/home/child-profiles",
]);

let authorizedOperation = Promise.resolve();
let authorizationGeneration = 0;
let snapshotGeneration = 0;
let authorizedCacheController = null;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        cache.addAll([
          "/manifest.webmanifest",
          "/icon.svg",
          "/icon-192.png",
          "/icon-512.png",
        ]),
      ),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) => key.startsWith("thrive-bank-") &&
                key !== SHELL_CACHE &&
              key !== AUTHORIZED_CACHE &&
              key !== AUTHORIZED_SESSION_CACHE,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data?.type === "ACTIVATE_UPDATE") {
    event.waitUntil(self.skipWaiting());
    return;
  }
  if (
    event.data?.type === "REMOVE_AUTHORIZED_HOUSEHOLD" &&
    typeof event.data.guardianId === "string" &&
    typeof event.data.householdId === "string"
  ) {
    snapshotGeneration += 1;
    authorizedCacheController?.abort();
    event.waitUntil(enqueueAuthorizedOperation(async () => {
      if (await activeGuardianId() !== event.data.guardianId) {
        throw new Error("The Household does not belong to the active Guardian.");
      }
      const sessionCache = await caches.open(AUTHORIZED_SESSION_CACHE);
      await sessionCache.put(
        REMOVED_HOUSEHOLD_PREFIX + event.data.householdId,
        new Response("removed"),
      );
      // Other saved documents may include the deleted Household in their switcher.
      await caches.delete(AUTHORIZED_CACHE);
    }).then(
      () => event.ports[0]?.postMessage({ ok: true }),
      () => event.ports[0]?.postMessage({ ok: false }),
    ));
    return;
  }
  if (
    event.data?.type === "SET_AUTHORIZED_GUARDIAN" &&
    typeof event.data.guardianId === "string"
  ) {
    event.waitUntil(
      enqueueAuthorizedOperation(() =>
        establishActiveGuardian(event.data.guardianId),
      ).then(
        () => event.ports[0]?.postMessage({ ok: true }),
        () => event.ports[0]?.postMessage({ ok: false }),
      ),
    );
    return;
  }
  if (
    event.data?.type !== "CACHE_AUTHORIZED_HOUSEHOLD" ||
    typeof event.data.guardianId !== "string" ||
    typeof event.data.householdId !== "string" ||
    typeof event.data.url !== "string"
  ) {
    return;
  }
  const url = new URL(event.data.url, self.location.origin);
  if (
    url.origin !== self.location.origin ||
    !AUTHORIZED_PAGES.has(url.pathname) ||
    url.searchParams.get("household") !== event.data.householdId
  ) {
    event.ports[0]?.postMessage({ ok: false });
    return;
  }
  const generation = snapshotGeneration;
  event.waitUntil(
    enqueueAuthorizedOperation(async () => {
      if (generation !== snapshotGeneration) {
        throw new DOMException("The authorized device session has ended.", "AbortError");
      }
      const controller = new AbortController();
      const cachedAssets = new Set();
      authorizedCacheController = controller;
      try {
        await establishActiveGuardian(event.data.guardianId, controller.signal);
        await cacheShellAssets(event.data.assets, controller.signal, cachedAssets);
        await cacheAuthorizedHousehold(url, true, controller.signal, cachedAssets);
      } finally {
        authorizedCacheController = null;
      }
    }).then(
      () => event.ports[0]?.postMessage({ ok: true }),
      (error) => event.ports[0]?.postMessage({
        ok: false,
        cancelled: error?.name === "AbortError",
      }),
    ),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (
    request.method === "DELETE" &&
    url.origin === self.location.origin &&
    url.pathname === "/api/v1/auth/session"
  ) {
    event.respondWith(signOutResponse(request));
    return;
  }
  if (request.method !== "GET") {
    return;
  }
  if (url.origin !== self.location.origin) {
    return;
  }

  if (
    request.mode === "navigate" ||
    (request.headers.get("RSC") === "1" &&
      AUTHORIZED_PAGES.has(url.pathname))
  ) {
    event.respondWith(navigationResponse(request, url));
    return;
  }
  if (url.pathname.startsWith("/_next/")) {
    event.respondWith(applicationAssetResponse(request));
    return;
  }
  if (
    url.pathname === "/manifest.webmanifest" ||
    url.pathname.startsWith("/icon")
  ) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ??
          fetch(request).then(async (response) => {
            if (response.ok) {
              const cache = await caches.open(SHELL_CACHE);
              await cache.put(request, response.clone());
            }
            return response;
          }),
      ),
    );
  }
});

async function applicationAssetResponse(request, signal) {
  const cached = await caches.match(request);
  // Mutable development URLs need revalidation; immutable bundles can be reused immediately.
  if (
    cached &&
    /(?:^|,)\s*immutable\s*(?:,|$)/i.test(
      cached.headers.get("cache-control") ?? "",
    )
  ) {
    return cached;
  }
  // Bound page-load revalidation; snapshot jobs retain their explicit cancellation signal.
  const revalidation = cached && !signal ? new AbortController() : null;
  const timer = revalidation
    ? setTimeout(() => revalidation.abort(), ASSET_REVALIDATION_TIMEOUT_MS)
    : null;
  try {
    const response = await fetch(request, { signal: signal ?? revalidation?.signal });
    if (response.ok) {
      const cache = await caches.open(SHELL_CACHE);
      await cache.put(request, response.clone());
    }
    return response;
  } catch (error) {
    if (!cached || (!(error instanceof TypeError) && !revalidation?.signal.aborted)) {
      throw error;
    }
    return cached;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

async function navigationResponse(request, url) {
  if (url.searchParams.has("household") &&
    await householdRemoved(url.searchParams.get("household"))) {
    return Response.redirect(new URL("/home?notice=unavailable", self.location.origin));
  }
  const generation = authorizationGeneration;
  try {
    const response = await fetch(request);
    if (generation !== authorizationGeneration && url.pathname.startsWith("/home")) {
      return Response.redirect(new URL("/", self.location.origin));
    }
    if (url.searchParams.has("household") &&
      await householdRemoved(url.searchParams.get("household"))) {
      return Response.redirect(new URL("/home?notice=unavailable", self.location.origin));
    }
    if (
      response.ok &&
      new URL(response.url).pathname === "/" &&
      (url.pathname === "/" || url.pathname.startsWith("/home"))
    ) {
      await enqueueAuthorizedOperation(clearActiveGuardian);
    }
    return response;
  } catch (error) {
    if (!(error instanceof TypeError)) {
      throw error;
    }
    if (!(await activeGuardianId())) {
      throw error;
    }
    const cache = await caches.open(AUTHORIZED_CACHE);
    let documentRequest = request;
    if (request.headers.get("RSC") === "1") {
      // Next accepts HTML as a document fallback; omit its page-data marker and headers.
      const documentUrl = new URL(url);
      documentUrl.searchParams.delete("_rsc");
      documentRequest = new Request(documentUrl, {
        headers: { accept: "text/html" },
      });
    }
    const cached = await cache.match(documentRequest);
    if (cached) {
      return offlineDocumentResponse(cached, request);
    }
    if (url.pathname === "/home/history" && url.searchParams.has("household")) {
      const historyShell = (await cache.keys()).find((key) => {
        const savedUrl = new URL(key.url);
        return savedUrl.pathname === "/home/history" &&
          savedUrl.searchParams.get("household") === url.searchParams.get("household");
      });
      if (historyShell) {
        return offlineDocumentResponse(await cache.match(historyShell), request);
      }
    }
    if (url.pathname === "/home" && !url.search) {
      const lastAuthorized = await cache.match(
        new Request(new URL("/home", self.location.origin)),
      );
      if (lastAuthorized) {
        return offlineDocumentResponse(lastAuthorized, request);
      }
    }
    throw error;
  }
}

function offlineDocumentResponse(response, request) {
  // A synthetic response retains the requested child URL instead of the saved shell's URL.
  return request.headers.get("RSC") === "1"
    ? new Response(response.body, response)
    : response;
}

async function cacheAuthorizedHousehold(url, cacheRelatedViews = true, signal, cachedAssets) {
  if (await householdRemoved(url.searchParams.get("household"))) {
    throw new Error("This Household is no longer available.");
  }
  const request = new Request(url, {
    cache: "no-store",
    credentials: "include",
    headers: { accept: "text/html" },
    signal,
  });
  const response = await fetch(request);
  if (!response.ok ||
    new URL(response.url).searchParams.get("household") !== url.searchParams.get("household")) {
    throw new Error("The authorized Household could not be cached.");
  }

  // Client navigation may not load the entry chunks needed by a saved full document.
  const document = await response.clone().text();
  const assets = [...document.matchAll(/<(?:script|link)\b[^>]*\b(?:src|href)="([^"]+)"/g)]
    .map((match) => new URL(match[1].replaceAll("&amp;", "&"), url))
    .filter((asset) => asset.origin === self.location.origin &&
      asset.pathname.startsWith("/_next/static/"))
    .map((asset) => asset.href);
  await cacheShellAssets(JSON.stringify([...new Set(assets)]), signal, cachedAssets);

  if (cacheRelatedViews &&
    (url.pathname !== "/home" || url.searchParams.get("tab") === "manage")) {
    const homeUrl = new URL("/home", self.location.origin);
    homeUrl.searchParams.set("household", url.searchParams.get("household"));
    await cacheAuthorizedHousehold(homeUrl, false, signal, cachedAssets);
  }
  signal?.throwIfAborted();
  await replaceAuthorizedHousehold(request, response);
  if (cacheRelatedViews && url.pathname === "/home" &&
    url.searchParams.get("tab") === "manage") {
    for (const path of ["/home/catalog", "/home/child-profiles"]) {
      const managementUrl = new URL(path, self.location.origin);
      managementUrl.searchParams.set("household", url.searchParams.get("household"));
      await cacheAuthorizedHousehold(managementUrl, false, signal, cachedAssets);
    }
  }
}

async function householdRemoved(householdId) {
  if (!householdId) return false;
  const cache = await caches.open(AUTHORIZED_SESSION_CACHE);
  return Boolean(await cache.match(REMOVED_HOUSEHOLD_PREFIX + householdId));
}

async function cacheShellAssets(serialized, signal, cachedAssets = new Set()) {
  if (serialized === undefined) {
    return;
  }
  const assets = JSON.parse(serialized);
  if (!Array.isArray(assets) || assets.some((asset) => {
    if (typeof asset !== "string") {
      return true;
    }
    const url = new URL(asset, self.location.origin);
    return url.origin !== self.location.origin ||
      !url.pathname.startsWith("/_next/static/");
  })) {
    throw new Error("Only application assets can be cached with a Household.");
  }
  await Promise.all(assets.map(async (asset) => {
    if (cachedAssets.has(asset)) return;
    const response = await applicationAssetResponse(asset, signal);
    if (!response.ok) {
      throw new Error("An offline application asset could not be cached.");
    }
    cachedAssets.add(asset);
  }));
}

async function replaceAuthorizedHousehold(request, response) {
  const cache = await caches.open(AUTHORIZED_CACHE);
  const url = new URL(request.url);
  await Promise.all((await cache.keys()).filter((key) => {
    const saved = new URL(key.url);
    if (saved.pathname === "/home" && !saved.search) {
      return false;
    }
    return saved.searchParams.get("household") !== url.searchParams.get("household") ||
      (saved.pathname === url.pathname &&
        (url.pathname !== "/home" ||
          (saved.searchParams.get("tab") === "manage") ===
            (url.searchParams.get("tab") === "manage")));
  }).map((key) => cache.delete(key)));
  await cache.put(request, response.clone());
  if (url.pathname === "/home" && url.searchParams.get("tab") !== "manage") {
    await cache.put(new URL("/home", self.location.origin), response);
  }
}

async function signOutResponse(request) {
  const response = await fetch(request);
  if (response.ok) {
    authorizationGeneration += 1;
    snapshotGeneration += 1;
    authorizedCacheController?.abort();
    await enqueueAuthorizedOperation(clearActiveGuardian);
  }
  return response;
}

function enqueueAuthorizedOperation(operation) {
  authorizedOperation = authorizedOperation.then(operation, operation);
  return authorizedOperation;
}

async function setActiveGuardian(guardianId) {
  const currentGuardianId = await activeGuardianId();
  if (currentGuardianId === guardianId) {
    return;
  }
  await caches.delete(AUTHORIZED_CACHE);
  const sessionCache = await caches.open(AUTHORIZED_SESSION_CACHE);
  await sessionCache.put(
    new Request(new URL(ACTIVE_GUARDIAN_URL, self.location.origin)),
    new Response(guardianId, {
      headers: { "content-type": "text/plain; charset=utf-8" },
    }),
  );
}

async function establishActiveGuardian(guardianId, signal) {
  const response = await fetch("/api/v1/guardian", {
    cache: "no-store",
    credentials: "include",
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) {
    await clearActiveGuardian();
    throw new Error("An authenticated Guardian is required.");
  }
  const body = await response.json();
  if (body?.data?.guardian?.id !== guardianId) {
    await clearActiveGuardian();
    throw new Error("The active Guardian does not match this page.");
  }
  await setActiveGuardian(guardianId);
  // Navigation can create an uncontrolled document after the activation-time claim.
  await self.clients.claim();
}

async function clearActiveGuardian() {
  authorizationGeneration += 1;
  snapshotGeneration += 1;
  await Promise.all([
    caches.delete(AUTHORIZED_CACHE),
    caches.delete(AUTHORIZED_SESSION_CACHE),
  ]);
}

async function activeGuardianId() {
  const response = await caches
    .open(AUTHORIZED_SESSION_CACHE)
    .then((cache) =>
      cache.match(
        new Request(new URL(ACTIVE_GUARDIAN_URL, self.location.origin)),
      ),
    );
  return response?.text();
}
