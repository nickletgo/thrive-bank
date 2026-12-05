"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";

import { waitForServiceWorkerUpdate } from "../service-worker-update-coordination";
import { retainHouseholdHistory } from "./history/ledger-cache";
import {
  assertDeviceSessionGeneration,
  DEVICE_SESSION_GENERATION_KEY,
  deviceSessionGeneration,
} from "./device-session";
import {
  assertHouseholdActive,
  HOUSEHOLD_REMOVED_EVENT,
  isHouseholdRemoved,
} from "./household-device";

let pendingCache: Promise<void> = Promise.resolve();
let cacheGeneration = 0;
let cacheController = new AbortController();

export function AuthorizedGuardianCacheScope({
  guardianId,
  generation,
}: {
  guardianId: string;
  generation: string | null;
}) {
  const router = useRouter();
  useEffect(() => {
    const checkSession = () => {
      if (generation !== localStorage.getItem(DEVICE_SESSION_GENERATION_KEY)) {
        window.location.replace("/");
      }
      const householdId = new URL(location.href).searchParams.get("household");
      if (householdId && isHouseholdRemoved(guardianId, householdId)) {
        window.location.replace("/home?notice=unavailable");
      }
    };
    const onStorage = (event: StorageEvent) => {
      if (
        event.key === DEVICE_SESSION_GENERATION_KEY ||
        event.key === null ||
        event.key.startsWith(`thrive-bank:removed:${guardianId}:`)
      ) {
        checkSession();
      }
      if (event.key?.startsWith(`thrive-bank:removed:${guardianId}:`)) {
        router.refresh();
      }
    };
    const onHouseholdRemoved = () => {
      checkSession();
      router.refresh();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener(HOUSEHOLD_REMOVED_EVENT, onHouseholdRemoved);
    window.addEventListener("pageshow", checkSession);
    document.addEventListener("visibilitychange", checkSession);
    checkSession();
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(HOUSEHOLD_REMOVED_EVENT, onHouseholdRemoved);
      window.removeEventListener("pageshow", checkSession);
      document.removeEventListener("visibilitychange", checkSession);
    };
  }, [guardianId, generation, router]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) {
      return;
    }
    void enqueueCacheOperation(() => {
      assertDeviceSessionGeneration(generation);
      return postToServiceWorker({
        type: "SET_AUTHORIZED_GUARDIAN",
        guardianId,
      });
    }).catch(reportCacheError);
  }, [guardianId, generation]);

  return null;
}

export function AuthorizedHouseholdCache({
  guardianId,
  householdId,
  version,
  activeTab = "home",
}: {
  guardianId: string;
  householdId: string;
  version: string;
  activeTab?: "home" | "manage";
}) {
  const pathname = usePathname();
  useEffect(() => {
    if (!("serviceWorker" in navigator)) {
      return;
    }
    void cacheAuthorizedHouseholdView({
      guardianId,
      householdId,
    }).catch(reportCacheError);
  }, [guardianId, householdId, version, activeTab, pathname]);

  return null;
}

export async function cacheAuthorizedHouseholdView(options: {
  guardianId: string;
  householdId: string;
}) {
  const sessionGeneration = deviceSessionGeneration();
  const currentUrl = new URL(window.location.href);
  return enqueueCacheOperation(() =>
    cacheCurrentView(options, sessionGeneration, currentUrl),
  );
}

export async function stopAuthorizedHouseholdCaching() {
  cacheGeneration += 1;
  cacheController.abort();
  cacheController = new AbortController();
  await pendingCache.then(
    () => undefined,
    () => undefined,
  );
}

export async function removeAuthorizedHouseholdCache(
  guardianId: string,
  householdId: string,
) {
  await stopAuthorizedHouseholdCaching();
  if ("serviceWorker" in navigator) {
    const registration = await navigator.serviceWorker.getRegistration();
    const worker = navigator.serviceWorker.controller ?? registration?.active;
    if (worker) {
      await postToServiceWorker({
        type: "REMOVE_AUTHORIZED_HOUSEHOLD",
        guardianId,
        householdId,
      }, worker);
    }
  }
}

async function cacheCurrentView(
  { guardianId, householdId }: { guardianId: string; householdId: string },
  sessionGeneration: string | null,
  currentUrl: URL,
) {
  assertDeviceSessionGeneration(sessionGeneration);
  assertHouseholdActive(guardianId, householdId);
  const cachesCurrentView =
    (currentUrl.pathname === "/home" ||
      currentUrl.pathname === "/home/history" ||
      currentUrl.pathname === "/home/catalog" ||
      currentUrl.pathname === "/home/child-profiles") &&
    currentUrl.searchParams.get("household") === householdId;
  if (!cachesCurrentView) {
    return;
  }

  retainHouseholdHistory(guardianId, householdId);
  await postToServiceWorker({
    type: "CACHE_AUTHORIZED_HOUSEHOLD",
    guardianId,
    householdId,
    url: `${currentUrl.pathname}${currentUrl.search}`,
    assets: JSON.stringify([
      ...new Set(
        [
          ...performance
            .getEntriesByType("resource")
            .map((entry) => entry.name),
          ...Array.from(document.scripts, (script) => script.src),
          ...Array.from(
            document.querySelectorAll<HTMLLinkElement>(
              'link[rel="stylesheet"], link[rel="preload"]',
            ),
            (link) => link.href,
          ),
        ].filter((address) => {
          if (!address) {
            return false;
          }
          const url = new URL(address, currentUrl);
          return (
            url.origin === currentUrl.origin &&
            url.pathname.startsWith("/_next/static/")
          );
        }),
      ),
    ]),
  });
}

function enqueueCacheOperation(operation: () => Promise<void>) {
  const generation = cacheGeneration;
  const run = () => generation === cacheGeneration ? operation() : Promise.resolve();
  pendingCache = pendingCache.then(run, run);
  return pendingCache;
}

function postToServiceWorker(message: Record<string, string>, knownWorker?: ServiceWorker) {
  const signal = cacheController.signal;
  return new Promise<void>((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener("abort", cancel, { once: true });
    void sendToServiceWorker(message, signal, knownWorker).then(resolve, reject).finally(() => {
      signal.removeEventListener("abort", cancel);
    });
  });
}

async function sendToServiceWorker(
  message: Record<string, string>,
  signal: AbortSignal,
  knownWorker?: ServiceWorker,
) {
  let registration: ServiceWorkerRegistration | undefined;
  if (!knownWorker && !navigator.serviceWorker.controller) {
    const current = await navigator.serviceWorker.getRegistration();
    // An active worker is usable even if readiness stalls after document replacement.
    registration = current?.active ? current : await navigator.serviceWorker.ready;
  }
  if (!knownWorker) await waitForServiceWorkerUpdate();
  const worker = knownWorker ?? navigator.serviceWorker.controller ?? registration?.active;
  if (!worker) {
    throw new Error("The offline application shell is not active.");
  }
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      if (
        typeof event.data === "object" &&
        event.data !== null &&
        "ok" in event.data &&
        event.data.ok === true
      ) {
        resolve();
        return;
      }
      if (
        typeof event.data === "object" &&
        event.data !== null &&
        "cancelled" in event.data &&
        event.data.cancelled === true
      ) {
        reject(new DOMException("The authorized cache operation was cancelled.", "AbortError"));
        return;
      }
      reject(new Error("The authorized Household could not be cached."));
    };
    worker.postMessage(message, [channel.port2]);
  });
}

function reportCacheError(error: unknown) {
  if (!navigator.onLine ||
    (error instanceof DOMException && error.name === "AbortError")) {
    return;
  }
  console.error(
    error instanceof Error
      ? error.message
      : "The authorized Household could not be cached.",
  );
}
