"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";

import type { ChildProfileView } from "@/server/child-profiles/contract";
import type { HouseholdView } from "@/server/households/contract";
import type { OfflineCommand } from "@/server/offline-commands/contract";
import type {
  SubmissionOutcome,
  TentativeAction,
  TentativeActionContext,
} from "./tentative-action-queue";
import { trapDialogFocus } from "./dialog-focus";
import { useClientReady } from "../use-client-ready";

type SubmitAction = (
  command: OfflineCommand,
  context: TentativeActionContext,
) => Promise<SubmissionOutcome>;

export function ChildProfileLifecycle({
  profiles,
  actions,
  submitAction,
  children,
}: {
  profiles: ChildProfileView[];
  actions: TentativeAction[];
  submitAction: SubmitAction;
  children: ReactNode;
}) {
  const ready = useClientReady();
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function changeArchival(profile: ChildProfileView) {
    setError("");
    setSubmitting(true);
    try {
      const outcome = await submitAction(
        {
          commandId: crypto.randomUUID(),
          type: profile.archivedAt
            ? "CHILD_PROFILE_RESTORE"
            : "CHILD_PROFILE_ARCHIVE",
          causalPredecessorIds: [],
          payload: { childProfileId: profile.id },
        },
        {
          label: `${profile.archivedAt ? "Restore" : "Archive"} ${profile.displayName}`,
          childProfileId: profile.id,
          childDisplayName: profile.displayName,
        },
      );
      if (outcome.status === "REJECTED") {
        setError(outcome.error.message);
      }
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "The Child Profile could not be updated.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section
      aria-labelledby="manage-child-profiles-title"
      className="household-lifecycle"
    >
      <h2 id="manage-child-profiles-title">Manage Child Profiles</h2>
      <p>Archived profiles do not appear on Home.</p>
      {profiles.map((profile) => {
        const creating = actions.some(
          (action) =>
            action.status === "TENTATIVE" &&
            action.envelope.type === "CHILD_PROFILE_CREATE" &&
            action.envelope.commandId === profile.id,
        );
        return (
          <article
            aria-label={`${profile.displayName} Child Profile`}
            className="lifecycle-profile"
            key={profile.id}
          >
            <h3>{profile.displayName}</h3>
            {creating ? (
              <p className="tentative-label">Tentative Child Profile</p>
            ) : null}
            {profile.archivedAt ? (
              <p>{profile.displayName} is archived.</p>
            ) : null}
            <button
              className="secondary-button"
              disabled={
                !ready ||
                submitting ||
                creating ||
                actions.some(
                  (action) =>
                    (action.envelope.type === "CHILD_PROFILE_ARCHIVE" ||
                      action.envelope.type === "CHILD_PROFILE_RESTORE") &&
                    action.context.childProfileId === profile.id &&
                    action.status === "TENTATIVE",
                )
              }
              onClick={() => void changeArchival(profile)}
              type="button"
            >
              {profile.archivedAt ? "Restore" : "Archive"} {profile.displayName}
            </button>
          </article>
        );
      })}
      {profiles.length === 0 ? <p>No Child Profiles yet.</p> : null}
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      {children}
    </section>
  );
}

export function HouseholdLifecycle({
  household,
  actions,
  submitAction,
}: {
  household: HouseholdView;
  actions: TentativeAction[];
  submitAction: SubmitAction;
}) {
  const ready = useClientReady();
  const [deleting, setDeleting] = useState(false);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const deletionPending = actions.some(
    (action) =>
      action.envelope.type === "HOUSEHOLD_DELETE" &&
      action.status === "TENTATIVE",
  );

  return (
    <section className="household-lifecycle">
      <div className="household-delete">
        <p>Permanent deletion erases this Household and all its records.</p>
        <button
          className="danger-button"
          disabled={!ready || deletionPending}
          onClick={() => setDeleting(true)}
          ref={deleteButton}
          type="button"
        >
          Delete Household
        </button>
        {deletionPending ? (
          <p role="status">
            Deletion pending. {household.name} remains on this device until
            the server accepts it.
          </p>
        ) : null}
      </div>
      {deleting ? (
        <DeleteHouseholdDialog
          household={household}
          onClose={() => {
            setDeleting(false);
            queueMicrotask(() => deleteButton.current?.focus());
          }}
          submitAction={submitAction}
        />
      ) : null}
    </section>
  );
}

function DeleteHouseholdDialog({
  household,
  onClose,
  submitAction,
}: {
  household: HouseholdView;
  onClose: () => void;
  submitAction: SubmitAction;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmationName, setConfirmationName] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  return (
    <dialog
      aria-labelledby="delete-household-title"
      aria-describedby="delete-household-scope"
      className="award-review lifecycle-deletion-dialog"
      onKeyDown={(event) =>
        trapDialogFocus(event, () => {
          if (!submitting) onClose();
        })
      }
      onCancel={(event) => {
        event.preventDefault();
        if (!submitting) onClose();
      }}
      ref={dialog}
      role="alertdialog"
    >
      <h2 id="delete-household-title">Delete {household.name} permanently?</h2>
      <p id="delete-household-scope">
        This erases all Child Profiles, Star Ledger, Catalog, Redemptions, and
        Bank Days in {household.name}, including queued actions and saved data
        on this device. Other Households are not affected. This cannot be
        undone.
      </p>
      <form
        className="award-form"
        onSubmit={async (event) => {
          event.preventDefault();
          if (confirmationName !== household.name || submitting) return;
          setSubmitting(true);
          setError("");
          try {
            const outcome = await submitAction(
              {
                commandId: crypto.randomUUID(),
                type: "HOUSEHOLD_DELETE",
                causalPredecessorIds: [],
                payload: { confirmationName },
              },
              { label: `Delete ${household.name} permanently` },
            );
            if (outcome.status === "REJECTED") {
              setError(outcome.error.message);
            } else {
              onClose();
            }
          } catch (error) {
            setError(
              error instanceof Error
                ? error.message
                : "The Household could not be deleted.",
            );
          } finally {
            setSubmitting(false);
          }
        }}
      >
        <div className="field">
          <label htmlFor="delete-household-name">
            Type {household.name} to confirm
          </label>
          <input
            autoComplete="off"
            disabled={submitting}
            id="delete-household-name"
            onChange={(event) => setConfirmationName(event.target.value)}
            value={confirmationName}
          />
        </div>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="review-actions">
          <button
            className="secondary-button"
            disabled={submitting}
            onClick={onClose}
            type="button"
          >
            Keep Household
          </button>
          <button
            className="danger-button"
            disabled={submitting || confirmationName !== household.name}
            type="submit"
          >
            {submitting
              ? "Submitting deletion..."
              : `Delete ${household.name} permanently`}
          </button>
        </div>
      </form>
    </dialog>
  );
}
