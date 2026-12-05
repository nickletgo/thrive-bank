"use client";

import { useEffect, useState } from "react";

import { PwaInstall } from "./pwa-install";
import { PwaUpdate } from "./pwa-update";
import { PwaConnectivity } from "./pwa-connectivity";

export function PwaRegistration() {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let mounted = true;
    if (!("serviceWorker" in navigator)) {
      return;
    }
    let registering = false;
    async function register() {
      if (registering) return;
      registering = true;
      try {
        const workerRegistration = await navigator.serviceWorker.register("/service-worker.js", { updateViaCache: "none" });
        if (mounted) {
          setRegistration(workerRegistration);
          setUnavailable(false);
        }
      } catch {
        if (mounted) setUnavailable(true);
        console.error("The offline application shell could not be installed.");
      } finally {
        registering = false;
      }
    }
    function recoverOfflineSetup() {
      if (!navigator.serviceWorker.controller && navigator.onLine && document.visibilityState === "visible") {
        void register();
      }
    }
    void register();
    window.addEventListener("online", recoverOfflineSetup);
    document.addEventListener("visibilitychange", recoverOfflineSetup);
    return () => {
      mounted = false;
      window.removeEventListener("online", recoverOfflineSetup);
      document.removeEventListener("visibilitychange", recoverOfflineSetup);
    };
  }, [attempt]);

  return (
    <aside className="pwa-tools" aria-label="Application tools">
      <PwaConnectivity />
      {unavailable ? (
        <section className="pwa-update" aria-label="Offline setup">
          <p role="status">Offline setup is unavailable. Keep this page open and retry when connected.</p>
          <button
            type="button"
            className="secondary-button"
            onClick={() => { setUnavailable(false); setAttempt((value) => value + 1); }}
          >
            Retry offline setup
          </button>
        </section>
      ) : null}
      <PwaUpdate registration={registration} />
      <PwaInstall />
    </aside>
  );
}
