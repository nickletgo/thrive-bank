"use client";

import { useEffect, useRef, useState } from "react";

import {
  clearGuardianDeviceData,
  hasUnsentTentativeActions,
} from "./tentative-action-queue";
import { trapDialogFocus } from "./dialog-focus";
import { useClientReady } from "../use-client-ready";

export function SignOutButton({ guardianId }: { guardianId: string }) {
  const ready = useClientReady();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const confirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (confirming) {
      confirmButton.current?.focus();
    }
  }, [confirming]);

  async function signOut() {
    setPending(true);
    setError("");
    let response: Response;
    try {
      response = await fetch("/api/v1/auth/session", {
        method: "DELETE",
      });
    } catch (fetchError) {
      if (fetchError instanceof TypeError) {
        setError("Sign out needs a connection. Try again when online.");
        setPending(false);
        return;
      }
      throw fetchError;
    }
    if (response.ok) {
      await clearGuardianDeviceData(guardianId);
      window.location.replace("/");
      return;
    }
    setError("Sign out could not be completed.");
    setPending(false);
  }

  return (
    <div className="sign-out-control">
      <button
        className="secondary-button"
        disabled={!ready || pending}
        onClick={() => {
          if (hasUnsentTentativeActions(guardianId)) {
            setConfirming(true);
          } else {
            void signOut();
          }
        }}
        type="button"
      >
        {pending ? "Signing out..." : "Sign out"}
      </button>
      {error ? (
        <span className="sign-out-error" role="alert">
          {error}
        </span>
      ) : null}
      {confirming ? (
        <div className="sheet-backdrop">
          <section
            aria-labelledby="sign-out-warning-title"
            aria-modal="true"
            className="award-review suspension-review"
            onKeyDown={(event) =>
              trapDialogFocus(event, () => setConfirming(false))
            }
            role="alertdialog"
          >
            <p className="eyebrow">Device data warning</p>
            <h2 id="sign-out-warning-title">Unsent Tentative Actions</h2>
            <p>
              Signing out will remove unsent Tentative Actions and the cached
              Household from this device. This cannot be undone.
            </p>
            <div className="review-actions">
              <button
                className="secondary-button"
                onClick={() => setConfirming(false)}
                type="button"
              >
                Keep me signed in
              </button>
              <button
                className="danger-button"
                onClick={() => void signOut()}
                ref={confirmButton}
                type="button"
              >
                Remove device data and sign out
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}
