"use client";

import { useEffect, useRef, useState } from "react";

import { trapDialogFocus } from "./home/dialog-focus";
import { deferServiceWorkerMessagesUntilControllerChange } from "./service-worker-update-coordination";

export function PwaUpdate({
  registration,
}: {
  registration: ServiceWorkerRegistration | null;
}) {
  const [waiting, setWaiting] = useState(false);
  const [updatedElsewhere, setUpdatedElsewhere] = useState(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const reloadRequested = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const reviewButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!registration) return;
    let controlled = Boolean(navigator.serviceWorker.controller);
    const workers = new Set<ServiceWorker>();
    const checkWaiting = () => setWaiting(Boolean(registration.waiting));
    const observeInstalling = () => {
      checkWaiting();
      const worker = registration.installing;
      if (worker && !workers.has(worker)) {
        workers.add(worker);
        worker.addEventListener("statechange", checkWaiting);
      }
    };
    const controllerChanged = () => {
      if (reloadRequested.current) {
        window.location.reload();
        return;
      }
      setWaiting(false);
      if (controlled) setUpdatedElsewhere(true);
      controlled = true;
    };
    const checkForUpdate = () => {
      if (navigator.onLine && document.visibilityState === "visible") {
        void registration.update().catch(() => {
          console.warn(
            "The application update check failed. The current version remains available.",
          );
        });
      }
    };
    observeInstalling();
    registration.addEventListener("updatefound", observeInstalling);
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      controllerChanged,
    );
    window.addEventListener("online", checkForUpdate);
    document.addEventListener("visibilitychange", checkForUpdate);
    return () => {
      registration.removeEventListener("updatefound", observeInstalling);
      navigator.serviceWorker.removeEventListener(
        "controllerchange",
        controllerChanged,
      );
      window.removeEventListener("online", checkForUpdate);
      document.removeEventListener("visibilitychange", checkForUpdate);
      workers.forEach((worker) =>
        worker.removeEventListener("statechange", checkWaiting),
      );
      if (timer.current) clearTimeout(timer.current);
    };
  }, [registration]);

  function close() {
    reloadRequested.current = false;
    if (timer.current) clearTimeout(timer.current);
    setWorking(false);
    dialog.current?.close();
    reviewButton.current?.focus();
  }

  function update() {
    setError("");
    if (!navigator.onLine) {
      setError(
        "Reconnect before updating. Your current app and Tentative Actions stay here.",
      );
      return;
    }
    if (updatedElsewhere && !registration?.waiting) {
      window.location.reload();
      return;
    }
    const worker = registration?.waiting;
    if (!worker) {
      setError("No update is waiting. Keep using this version.");
      return;
    }
    setWorking(true);
    reloadRequested.current = true;
    timer.current = setTimeout(() => {
      reloadRequested.current = false;
      setWorking(false);
      setError(
        "The update could not start. Your work is still here. Try again when ready.",
      );
    }, 15_000);
    deferServiceWorkerMessagesUntilControllerChange();
    worker.postMessage({ type: "ACTIVATE_UPDATE" });
  }

  if (!waiting && !updatedElsewhere) return null;

  return (
    <section className="pwa-update" aria-label="Application update">
      <p role="status">
        {updatedElsewhere
          ? "App updated in another tab. Reload when you are ready."
          : "Update ready. Your work will not reload automatically."}
      </p>
      <button
        className="secondary-button"
        type="button"
        ref={reviewButton}
        onClick={() => {
          setError("");
          dialog.current?.showModal();
          cancelButton.current?.focus();
        }}
      >
        Review update
      </button>
      <dialog
        className="pwa-dialog"
        ref={dialog}
        aria-labelledby="pwa-update-title"
        onCancel={(event) => {
          event.preventDefault();
          close();
        }}
        onKeyDown={(event) => trapDialogFocus(event, close)}
      >
        <h2 id="pwa-update-title">Update Thrive Bank</h2>
        <p>
          Finish or save your work before reloading. Unsubmitted form entries
          will be lost.
        </p>
        <p>
          Queued Tentative Actions stay on this device and will be revalidated
          when you reconnect. Updating does not sign you out or clear your saved
          Household view.
        </p>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        {working ? (
          <p role="status">Updating. This tab will reload when ready.</p>
        ) : null}
        <div className="pwa-dialog-actions">
          <button
            className="text-button"
            type="button"
            ref={cancelButton}
            onClick={close}
          >
            Not now
          </button>
          <button
            className="primary-button"
            type="button"
            disabled={working}
            onClick={update}
          >
            Update and reload
          </button>
        </div>
      </dialog>
    </section>
  );
}
