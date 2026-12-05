"use client";

import {
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";

import { Field } from "../household-experience";
import { trapDialogFocus } from "../dialog-focus";
import type { ChildProfileView } from "@/server/child-profiles/contract";
import type {
  ChildLedgerResult,
  LedgerEntryView,
} from "@/server/star-ledger/contract";
import type { OfflineCommand } from "@/server/offline-commands/contract";
import {
  type SubmissionOutcome,
  type TentativeAction,
  type TentativeActionContext,
  useTentativeActionQueue,
} from "../tentative-action-queue";
import { synchronizeChildHistory } from "./ledger-cache";
import { cacheAuthorizedHouseholdView } from "../authorized-household-cache";
import { useClientReady } from "../../use-client-ready";

type LedgerState = ChildLedgerResult["data"];

type SubmitTentativeAction = (
  envelope: OfflineCommand,
  context: TentativeActionContext,
) => Promise<SubmissionOutcome>;

const CORRECTABLE_TYPES = new Set(["STAR_AWARD", "PURCHASE_CONTRIBUTION"]);
const RESOLUTION_TYPES = new Set(["CORRECTION", "ERROR_ACKNOWLEDGMENT"]);

export function HistoryExperience({
  childProfiles,
  guardianId,
  householdId,
  initialChildId,
}: {
  childProfiles: ChildProfileView[];
  guardianId: string;
  householdId: string;
  initialChildId?: string;
}) {
  const ready = useClientReady();
  const [selectedChildId, setSelectedChildId] = useState(initialChildId);
  const [ledgersByChild, setLedgersByChild] = useState<
    Record<string, LedgerState>
  >({});
  const [loadingChildren, setLoadingChildren] = useState<string[]>([]);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState("");
  const [resolvingEntry, setResolvingEntry] = useState<{
    entry: LedgerEntryView;
    mode: "correct" | "acknowledge";
  }>();

  const ledger = selectedChildId ? ledgersByChild[selectedChildId] : undefined;
  const loading = selectedChildId ? loadingChildren.includes(selectedChildId) : false;
  const loads = useRef(new Map<string, Promise<void>>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const url = new URL(location.href);
    const childId = url.searchParams.get("child");
    if (url.searchParams.get("household") === householdId &&
      childProfiles.some((profile) => profile.id === childId)) {
      // An offline History shell may have been saved with another child selected.
      queueMicrotask(() => setSelectedChildId(childId ?? undefined));
    }
  }, [childProfiles, householdId]);

  const loadLedger = useCallback(
    async function load(childProfileId: string): Promise<void> {
      const active = loads.current.get(childProfileId);
      if (active) {
        return active.then(() => load(childProfileId));
      }
      if (!mounted.current) {
        return;
      }
      setLoadingChildren((current) => [...current, childProfileId]);
      setError("");
      const request = synchronizeChildHistory(guardianId, householdId, childProfileId)
        .then((result) => {
          if (mounted.current) {
            setLedgersByChild((current) => ({
              ...current,
              [childProfileId]: result.ledger,
            }));
            setOffline(result.offline);
          }
        })
        .catch((error: unknown) => {
          if (mounted.current) {
            setError(error instanceof TypeError
              ? "History needs a connection. Reconnect and retry History."
              : error instanceof Error ? error.message : "History could not be loaded.");
          }
        })
        .finally(() => {
          loads.current.delete(childProfileId);
          if (mounted.current) {
            setLoadingChildren((current) => current.filter((id) => id !== childProfileId));
          }
        });
      loads.current.set(childProfileId, request);
      await request;
    },
    [guardianId, householdId],
  );

  useEffect(() => {
    const synchronize = () => {
      if (selectedChildId) {
        void loadLedger(selectedChildId);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        synchronize();
      }
    };
    queueMicrotask(synchronize);
    window.addEventListener("online", synchronize);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", synchronize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [selectedChildId, loadLedger]);

  const {
    actions: queuedActions,
    submit: submitAction,
    syncError,
  } = useTentativeActionQueue({
    guardianId,
    householdId,
    onAccepted: (action) => {
      if (action.context.childProfileId) {
        void loadLedger(action.context.childProfileId);
      }
    },
    onChanges: () => {
      if (selectedChildId) {
        void loadLedger(selectedChildId);
      }
    },
  });
  const tentativeActions = queuedActions.filter(
    (action) =>
      action.envelope.type === "CORRECTION" ||
      action.envelope.type === "ERROR_ACKNOWLEDGMENT",
  );

  if (childProfiles.length === 0) {
    return (
      <section className="attention-area">
        <p>Create a Child Profile to see its History.</p>
      </section>
    );
  }

  const selectedChild = childProfiles.find(
    (profile) => profile.id === selectedChildId,
  );

  return (
    <section aria-labelledby="history-title">
      <p className="intro" id="history-title">
        Choose a child to see their complete Star Ledger.
      </p>

      {childProfiles.length > 1 ? (
        <div
          aria-label="Choose Child Profile"
          className="child-switcher"
          role="tablist"
        >
          {childProfiles.map((profile) => (
            <button
              aria-selected={profile.id === selectedChildId}
              className={
                profile.id === selectedChildId
                  ? "child-switch active"
                  : "child-switch"
              }
              disabled={!ready}
              key={profile.id}
              onClick={() => {
                setSelectedChildId(profile.id);
                const url = new URL(location.href);
                url.searchParams.set("child", profile.id);
                window.history.replaceState(null, "", url);
                if (!offline) {
                  void cacheAuthorizedHouseholdView({ guardianId, householdId })
                    .catch(() => setError("The selected History view could not be saved for offline use."));
                }
              }}
              role="tab"
              type="button"
            >
              {profile.displayName}
            </button>
          ))}
        </div>
      ) : null}

      {selectedChild ? (
        <div className="history-child-summary">
          <div>
            <strong className="history-child-name">
              {selectedChild.displayName}
            </strong>
            <span className="muted">
              {error && !ledger ? "History unavailable" : "Complete history"}
            </span>
          </div>
          <div>
            <div className="amount large history-child-balance">
              {(ledger?.childProfile.availableStars ??
                selectedChild.availableStars)}{" "}
              Stars
            </div>
            <div className="balance-label">available</div>
          </div>
        </div>
      ) : null}

      {selectedChild?.archivedAt ? (
        <p className="offline-notice" role="status">
          {selectedChild.displayName} is archived. Restore this Child Profile before adding activity.
        </p>
      ) : null}

      {error ? (
        <>
          <p className="form-error" role="alert">{error}</p>
          <button className="secondary-button history-retry-button" type="button" onClick={() => {
            if (selectedChildId) {
              void loadLedger(selectedChildId);
            }
          }}>Retry History</button>
        </>
      ) : null}

      {offline && ledger ? (
        <p className="offline-notice" role="status">
          Offline History. Uses the last saved Household view.
        </p>
      ) : null}
      {syncError ? (
        <p className="form-error" role="alert">
          {syncError}
        </p>
      ) : null}

      <TentativeCorrectionStatus
        actions={tentativeActions.filter(
          (item) => item.context.childProfileId === selectedChildId,
        )}
      />

      {loading && !ledger ? (
        <p>Loading History…</p>
      ) : ledger?.ledgerEntries.length ? (
        <div className="history-list">
          {ledger.ledgerEntries.map((entry) => (
            <HistoryItem
              readOnly={Boolean(selectedChild?.archivedAt)}
              entry={entry}
              key={entry.id}
              onAcknowledge={() =>
                setResolvingEntry({ entry, mode: "acknowledge" })
              }
              onCorrect={() => setResolvingEntry({ entry, mode: "correct" })}
            />
          ))}
        </div>
      ) : ledger ? (
        <p>No Ledger Entries yet.</p>
      ) : null}

      {resolvingEntry && selectedChild && !selectedChild.archivedAt ? (
        <CorrectionSheet
          child={selectedChild}
          entry={resolvingEntry.entry}
          mode={resolvingEntry.mode}
          onAccepted={() => setResolvingEntry(undefined)}
          onClose={() => setResolvingEntry(undefined)}
          onSwitchMode={(mode) =>
            setResolvingEntry({ entry: resolvingEntry.entry, mode })
          }
          onTentative={() => setResolvingEntry(undefined)}
          submitAction={submitAction}
        />
      ) : null}
    </section>
  );
}

function HistoryItem({
  entry,
  readOnly,
  onCorrect,
  onAcknowledge,
}: {
  entry: LedgerEntryView;
  readOnly: boolean;
  onCorrect: () => void;
  onAcknowledge: () => void;
}) {
  // A Correction is only offered for entries with concrete safe reversal
  // semantics (Star Awards and Purchase Contributions). Error
  // Acknowledgment is hidden by default for those and only reachable by
  // switching from a failed Correction (CORRECTION_VALUE_ALREADY_CONSUMED).
  // Redemption lifecycle entries have no Correction path at all, so
  // Acknowledgment is offered directly for them instead.
  const unresolved = !entry.resolution;
  const correctable = CORRECTABLE_TYPES.has(entry.type);
  const canCorrect = !readOnly && correctable && unresolved;
  const canAcknowledgeDirectly =
    !readOnly && !correctable && !RESOLUTION_TYPES.has(entry.type) && unresolved;
  return (
    <article className="history-item" data-entry-type={entry.type}>
      <div className="row">
        <div>
          <div className="history-title">{historyTitle(entry)}</div>
          <div className="muted">
            {formatTimestamp(entry.acceptedAt)} · {historyKind(entry)} ·{" "}
            {entry.guardian.displayName}
          </div>
          {entry.correctedEntry ? (
            <div className="muted">
              Corrects a {historyTypeLabel(entry.correctedEntry.type)} of{" "}
              {entry.correctedEntry.amount} Stars
            </div>
          ) : null}
          {entry.resolution ? (
            <span className="history-status-pill">
              {entry.resolution.type === "CORRECTION"
                ? "Corrected"
                : "Acknowledged"}
            </span>
          ) : null}
        </div>
        <span className="amount">
          {entry.amount > 0 ? `+${entry.amount}` : entry.amount} ★
        </span>
      </div>
      {canCorrect ? (
        <div className="history-item-actions">
          <button className="secondary-link" onClick={onCorrect} type="button">
            Correct
          </button>
        </div>
      ) : null}
      {canAcknowledgeDirectly ? (
        <div className="history-item-actions">
          <button
            className="secondary-link"
            onClick={onAcknowledge}
            type="button"
          >
            Acknowledge error
          </button>
        </div>
      ) : null}
    </article>
  );
}

function historyTitle(entry: LedgerEntryView) {
  if (entry.note) {
    return entry.note;
  }
  if (entry.purchaseContribution) {
    return entry.purchaseContribution.itemDescription;
  }
  return historyTypeLabel(entry.type);
}

function historyKind(entry: LedgerEntryView) {
  return historyTypeLabel(entry.type);
}

function historyTypeLabel(type: LedgerEntryView["type"]) {
  const labels: Record<LedgerEntryView["type"], string> = {
    STAR_AWARD: "Award",
    REDEMPTION_RESERVED: "Pending Redemption",
    REDEMPTION_FULFILLED: "Fulfilled Redemption",
    REDEMPTION_CANCELLED: "Cancelled Redemption",
    PURCHASE_CONTRIBUTION: "Purchase Contribution",
    CORRECTION: "Correction",
    ERROR_ACKNOWLEDGMENT: "Error Acknowledgment",
  };
  return labels[type];
}

function formatTimestamp(value: string) {
  return new Date(value).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function TentativeCorrectionStatus({
  actions,
}: {
  actions: TentativeAction[];
}) {
  if (actions.length === 0) {
    return null;
  }
  return (
    <div className="tentative-actions" aria-live="polite">
      {actions.map((item) => (
        <p
          className={
            item.status === "REJECTED" ? "tentative-rejected" : undefined
          }
          key={item.envelope.commandId}
        >
          {item.context.label} —{" "}
          {item.status === "TENTATIVE"
            ? "Tentative"
            : `Rejected: ${item.rejection?.message ?? "The server rejected this Tentative Action."}`}
        </p>
      ))}
    </div>
  );
}

function CorrectionSheet({
  child,
  entry,
  mode,
  onAccepted,
  onClose,
  onSwitchMode,
  onTentative,
  submitAction,
}: {
  child: ChildProfileView;
  entry: LedgerEntryView;
  mode: "correct" | "acknowledge";
  onAccepted: () => void;
  onClose: () => void;
  onSwitchMode: (mode: "correct" | "acknowledge") => void;
  onTentative: () => void;
  submitAction: SubmitTentativeAction;
}) {
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [errorCode, setErrorCode] = useState("");
  const confirmButton = useRef<HTMLButtonElement>(null);
  const valid = reason.trim().length > 0;
  const isCorrection = mode === "correct";
  const originalTitle = historyTitle(entry);

  useEffect(() => {
    queueMicrotask(() => confirmButton.current?.focus());
  }, [mode]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid) {
      return;
    }
    setError("");
    setErrorCode("");
    setSubmitting(true);
    const trimmedReason = reason.trim().replaceAll(/\s+/gu, " ");
    const commandId = crypto.randomUUID();
    const envelope: OfflineCommand = isCorrection
      ? {
          commandId,
          type: "CORRECTION",
          causalPredecessorIds: [],
          payload: { ledgerEntryId: entry.id, reason: trimmedReason },
        }
      : {
          commandId,
          type: "ERROR_ACKNOWLEDGMENT",
          causalPredecessorIds: [],
          payload: { ledgerEntryId: entry.id, reason: trimmedReason },
        };
    const outcome = await submitAction(envelope, {
      label: `${isCorrection ? "Correct" : "Acknowledge error for"} "${originalTitle}" for ${child.displayName}`,
      childProfileId: child.id,
      childDisplayName: child.displayName,
    });
    if (outcome.status === "REJECTED") {
      setError(outcome.error.message);
      setErrorCode(outcome.error.code);
      setSubmitting(false);
      return;
    }
    if (outcome.status === "TENTATIVE") {
      onTentative();
      return;
    }
    onAccepted();
  }

  return (
    <div className="sheet-backdrop">
      <section
        aria-labelledby="correction-sheet-title"
        aria-modal="true"
        className="award-review suspension-review"
        onKeyDown={(event: KeyboardEvent<HTMLElement>) =>
          trapDialogFocus(event, onClose)
        }
        role="alertdialog"
      >
        <p className="eyebrow">
          {isCorrection ? "Correction" : "Error Acknowledgment"}
        </p>
        <h2 id="correction-sheet-title">
          {isCorrection ? "Correct" : "Acknowledge an error for"}{" "}
          &ldquo;{originalTitle}&rdquo; for {child.displayName}
        </h2>
        <p>
          {isCorrection
            ? "This appends a reversing Ledger Entry and keeps the original entry visible."
            : "This records the mistake with no Star effect and keeps the original entry visible."}
        </p>
        <form onSubmit={submit}>
          <Field
            help={`A reason is required to ${isCorrection ? "correct" : "acknowledge"} this Ledger Entry.`}
            label="Reason"
          >
            <input
              maxLength={120}
              onChange={(event) => setReason(event.target.value)}
              required
              value={reason}
            />
          </Field>
          {error ? (
            <p className="form-error" role="alert">
              {error}
              {isCorrection && errorCode === "CORRECTION_VALUE_ALREADY_CONSUMED" ? (
                <>
                  {" "}
                  <button
                    className="text-button"
                    onClick={() => onSwitchMode("acknowledge")}
                    type="button"
                  >
                    Record an Error Acknowledgment instead
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
          <div className="review-actions">
            <button
              className="secondary-button"
              onClick={onClose}
              type="button"
            >
              Go back
            </button>
            <button
              className="danger-button"
              disabled={submitting || !valid}
              ref={confirmButton}
              type="submit"
            >
              {isCorrection ? "Confirm correction" : "Confirm acknowledgment"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
