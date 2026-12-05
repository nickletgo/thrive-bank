"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";

import {
  offlineCommandSchema,
  syncResponseSchema,
  type OfflineCommand,
} from "@/server/offline-commands/contract";
import { changesResponseSchema } from "@/server/star-ledger/contract";
import {
  cacheAuthorizedHouseholdView,
  removeAuthorizedHouseholdCache,
  stopAuthorizedHouseholdCaching,
} from "./authorized-household-cache";
import {
  assertDeviceSessionGeneration,
  deviceSessionGeneration,
  revokeDeviceSession,
} from "./device-session";
import {
  announceHouseholdRemoved,
  assertHouseholdActive,
  isHouseholdRemoved,
  markHouseholdRemoved,
} from "./household-device";

const rejectionSchema = z.object({
  code: z.string(),
  message: z.string(),
});
const householdIdSchema = z.string().uuid();

const causalResourceSchema = z
  .object({
    type: z.enum(["CHILD_PROFILE", "CATALOG_REWARD", "REDEMPTION"]),
    id: z.string().uuid(),
  })
  .strict();

const contextSchema = z
  .object({
    label: z.string().min(1),
    childProfileId: z.string().uuid().optional(),
    childDisplayName: z.string().optional(),
    tentativeStars: z.number().int().positive().optional(),
    causalDependencies: z
      .object({
        produces: causalResourceSchema.optional(),
        requires: z.array(causalResourceSchema).max(10).optional(),
      })
      .strict()
      .optional(),
    causalScope: z.string().min(1).optional(),
  })
  .strict()
  .transform(({ causalScope, ...context }) => {
    void causalScope;
    return context;
  });

const tentativeActionSchema = z
  .object({
    envelope: offlineCommandSchema,
    context: contextSchema,
    status: z.enum(["TENTATIVE", "REJECTED"]),
    rejection: rejectionSchema.optional(),
    createdAt: z.string().datetime(),
  })
  .strict();

const queueSchema = z
  .object({
    version: z.literal(1),
    cursor: z.string().optional(),
    actions: z.array(tentativeActionSchema),
  })
  .strict();

const endpointErrorSchema = z.object({
  error: rejectionSchema,
});

export type TentativeAction = z.infer<typeof tentativeActionSchema>;
export type TentativeActionContext = z.infer<typeof contextSchema>;
export type SubmissionOutcome =
  | { status: "ACCEPTED"; result: unknown }
  | { status: "REJECTED"; error: z.infer<typeof rejectionSchema> }
  | { status: "TENTATIVE" };

type QueueState = z.infer<typeof queueSchema>;
type QueueSynchronizationResult = {
  outcomes: Map<string, SubmissionOutcome>;
  accepted: Array<{ action: TentativeAction; result: unknown }>;
  rejected: TentativeAction[];
  hasChanges: boolean;
  didPullChanges: boolean;
  cacheUpdate: Promise<string>;
};

const activeQueueSynchronizations = new Set<Promise<unknown>>();
const queueSynchronizations = new Map<
  string,
  Promise<QueueSynchronizationResult>
>();
// Active views must also receive outcomes from rounds started by the layout.
const synchronizationListeners = new Map<string, Set<(result: QueueSynchronizationResult) => void>>();
const synchronizationRequests = new Map<string, {
  guardianId: string;
  controller: AbortController;
  writing: boolean;
}>();
const handledResumeEvents = new WeakSet<Event>();
const MAX_COMMAND_BATCH_SIZE = 100;

function abortGuardianRequests(guardianId: string, includeWrites: boolean) {
  for (const request of synchronizationRequests.values()) {
    if (request.guardianId === guardianId && (includeWrites || !request.writing)) {
      request.controller.abort();
    }
  }
}

export function interruptGuardianSynchronization(guardianId: string, event: Event) {
  // Layout and page listeners see the same event; do not cancel their replacement request.
  if (handledResumeEvents.has(event)) return;
  handledResumeEvents.add(event);
  // Repeated online/foreground notifications must not interrupt a healthy command batch.
  abortGuardianRequests(guardianId, event.type === "offline");
}

export function useTentativeActionQueue({
  guardianId,
  householdId,
  onAccepted,
  onChanges,
  onRejected,
  initialCursor,
}: {
  guardianId: string;
  householdId: string;
  onAccepted?: (action: TentativeAction, result: unknown) => void;
  onChanges?: () => void;
  onRejected?: (action: TentativeAction) => void;
  initialCursor?: string;
}) {
  const storageKey = tentativeQueueKey(guardianId, householdId);
  const [actions, setActions] = useState<TentativeAction[]>([]);
  const [syncProblem, setSyncProblem] = useState<{
    scope: "queue" | "sync" | "cache";
    message: string;
  }>();
  const synchronizing = useRef<
    Promise<Map<string, SubmissionOutcome>> | undefined
  >(undefined);
  const onAcceptedRef = useRef(onAccepted);
  const onChangesRef = useRef(onChanges);
  const onRejectedRef = useRef(onRejected);
  const needsInitialRefresh = useRef(false);
  useEffect(() => {
    onAcceptedRef.current = onAccepted;
    onChangesRef.current = onChanges;
    onRejectedRef.current = onRejected;
  }, [onAccepted, onChanges, onRejected]);
  useEffect(
    () => () => {
      onAcceptedRef.current = undefined;
      onChangesRef.current = undefined;
      onRejectedRef.current = undefined;
    },
    [],
  );

  const synchronize = useCallback(
    async (provided?: QueueState) => {
      if (synchronizing.current) {
        return synchronizing.current;
      }

      const tracked = synchronizeQueue(
        storageKey,
        guardianId,
        householdId,
        provided,
      ).then((result) => result.outcomes).finally(() => {
        synchronizing.current = undefined;
      });
      synchronizing.current = tracked;
      return tracked;
    },
    [guardianId, householdId, storageKey],
  );

  useEffect(() => {
    function reportError(error: unknown) {
      setSyncProblem({
        scope: error instanceof QueueReadError ? "queue" : "sync",
        message: queueErrorMessage(error),
      });
    }

    let stored: QueueState;
    try {
      stored = readQueue(storageKey);
    } catch (error) {
      queueMicrotask(() => reportError(error));
      return;
    }
    // A shared device cursor can advance while a different document is still loading.
    needsInitialRefresh.current = Boolean(initialCursor && stored.cursor && initialCursor !== stored.cursor);
    const onSynchronized = (result: QueueSynchronizationResult) => {
      setActions(readQueue(storageKey).actions);
      void result.cacheUpdate.then((cacheWarning) => {
        if (cacheWarning) setSyncProblem({ scope: "cache", message: cacheWarning });
      });
      result.accepted.forEach(({ action, result: acceptedResult }) =>
        onAcceptedRef.current?.(action, acceptedResult));
      result.rejected.forEach((action) => onRejectedRef.current?.(action));
      if (result.hasChanges || (needsInitialRefresh.current && result.didPullChanges)) {
        needsInitialRefresh.current = false;
        onChangesRef.current?.();
      }
    };
    const listeners = synchronizationListeners.get(storageKey) ??
      new Set<(result: QueueSynchronizationResult) => void>();
    listeners.add(onSynchronized);
    synchronizationListeners.set(storageKey, listeners);
    queueMicrotask(() => setActions(stored.actions));
    void synchronize(stored).catch(reportError);

    const sync = (event: Event) => {
      interruptGuardianSynchronization(guardianId, event);
      // A reconnect must retry after an older, failed network attempt settles.
      const previous = synchronizing.current ?? queueSynchronizations.get(storageKey) ?? Promise.resolve();
      void previous.then(
        () => synchronize(),
        () => synchronize(),
      ).catch(reportError);
    };
    const onVisibility = (event: Event) => {
      if (document.visibilityState === "visible") {
        sync(event);
      }
    };
    window.addEventListener("online", sync);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      listeners.delete(onSynchronized);
      if (listeners.size === 0) synchronizationListeners.delete(storageKey);
      window.removeEventListener("online", sync);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [guardianId, storageKey, synchronize, initialCursor]);

  const submit = useCallback(
    async (
      envelope: OfflineCommand,
      context: TentativeActionContext,
    ): Promise<SubmissionOutcome> => {
      const stored = readQueue(storageKey);
      assertHouseholdActive(guardianId, householdId);
      if (stored.actions.some((action) =>
        action.envelope.type === "HOUSEHOLD_DELETE" && action.status === "TENTATIVE")) {
        return {
          status: "REJECTED",
          error: {
            code: "HOUSEHOLD_DELETION_PENDING",
            message: "Household deletion is pending. Wait for it to be accepted before making other changes.",
          },
        };
      }
      if (envelope.type === "CHILD_PROFILE_ARCHIVE" &&
        stored.actions.some((action) => action.status === "TENTATIVE" &&
          (action.context.childProfileId === envelope.payload.childProfileId ||
            (action.context.causalDependencies?.produces?.type === "CHILD_PROFILE" &&
              action.context.causalDependencies.produces.id === envelope.payload.childProfileId)))) {
        return {
          status: "REJECTED",
          error: {
            code: "TENTATIVE_ACTIONS_UNRESOLVED",
            message: `Resolve earlier Tentative Actions for ${context.childDisplayName ?? "this Child Profile"} before archiving.`,
          },
        };
      }
      const causalPredecessorIds =
        context.causalDependencies?.requires?.flatMap((requirement) => {
          const predecessor = stored.actions.findLast(
            (action) =>
              action.status === "TENTATIVE" &&
              sameCausalResource(
                action.context.causalDependencies?.produces,
                requirement,
              ),
          );
          return predecessor ? [predecessor.envelope.commandId] : [];
        }) ?? [];
      const queuedEnvelope: OfflineCommand = {
        ...envelope,
        causalPredecessorIds: [
          ...new Set([
            ...envelope.causalPredecessorIds,
            ...causalPredecessorIds,
          ]),
        ],
      };
      const action: TentativeAction = {
        envelope: queuedEnvelope,
        context,
        status: "TENTATIVE",
        createdAt: new Date().toISOString(),
      };
      const next = {
        ...stored,
        actions: [...stored.actions, action],
      };
      writeQueue(storageKey, next, deviceSessionGeneration());
      setActions(next.actions);
      announceQueueChange();

      // Foreground commands must not wait for a background read to finish.
      const request = synchronizationRequests.get(storageKey);
      if (request && !request.writing) request.controller.abort();
      const previous = synchronizing.current ?? queueSynchronizations.get(storageKey);
      if (previous) await previous;
      const outcomes = await synchronize();
      return outcomes.get(queuedEnvelope.commandId) ?? {
        status: "TENTATIVE",
      };
    },
    [guardianId, householdId, storageKey, synchronize],
  );

  return {
    actions,
    submit,
    syncError: syncProblem?.message ?? "",
    syncErrorScope: syncProblem?.scope,
    synchronize,
  };
}

function sameCausalResource(
  left: z.infer<typeof causalResourceSchema> | undefined,
  right: z.infer<typeof causalResourceSchema>,
) {
  return left?.type === right.type && left.id === right.id;
}

export async function synchronizeGuardianQueues(guardianId: string) {
  if (!navigator.onLine) {
    return false;
  }
  const prefix = `thrive-bank:${guardianId}:`;
  const suffix = ":tentative-actions";
  const queueKeys = Array.from(
    { length: localStorage.length },
    (_, index) => localStorage.key(index),
  ).filter(
    (key): key is string =>
      Boolean(
        key &&
          key.startsWith(prefix) &&
          key.endsWith(suffix) &&
          key.length > prefix.length + suffix.length,
      ),
  );
  const storedQueues = queueKeys.flatMap((storageKey) => {
    const householdId = householdIdSchema.safeParse(
      storageKey.slice(prefix.length, -suffix.length),
    );
    return householdId.success
      ? [{ storageKey, householdId: householdId.data }]
      : [];
  });
  const results = await Promise.all(
    storedQueues.map(async ({ storageKey, householdId }) => {
      const active = queueSynchronizations.get(storageKey);
      if (active) await active;
      return synchronizeQueue(storageKey, guardianId, householdId);
    }),
  );
  return results.some(
    (result) =>
      result.accepted.length > 0 ||
      result.rejected.length > 0 ||
      result.hasChanges,
  );
}

function synchronizeQueue(
  storageKey: string,
  guardianId: string,
  householdId: string,
  provided?: QueueState,
) {
  if (!navigator.onLine) {
    return Promise.resolve(emptySynchronizationResult());
  }
  const active = queueSynchronizations.get(storageKey);
  if (active) {
    return active;
  }

  const controller = new AbortController();
  const request = { guardianId, controller, writing: false };
  synchronizationRequests.set(storageKey, request);
  const run = async (): Promise<QueueSynchronizationResult> => {
    if (isHouseholdRemoved(guardianId, householdId)) {
      return emptySynchronizationResult();
    }
    const generation = deviceSessionGeneration();
    const stored = provided ?? readQueue(storageKey);
    const pending = orderPendingActions(
      stored.actions.filter((action) => action.status === "TENTATIVE"),
    );
    if (!pending) {
      throw new Error(
        "Stored Tentative Actions contain an invalid causal cycle.",
      );
    }
    if (pending.length === 0) {
      const pulled = await pullHouseholdChanges(guardianId, householdId, controller.signal, stored.cursor);
      if (pulled) {
        const latest = readQueue(storageKey);
        writeQueue(storageKey, { ...latest, cursor: pulled.cursor }, generation);
        announceQueueChange();
      }
      return {
        ...emptySynchronizationResult(),
        hasChanges: pulled?.hasChanges ?? false,
        didPullChanges: pulled !== undefined,
      };
    }

    const outcomes = new Map<string, SubmissionOutcome>();
    const accepted: QueueSynchronizationResult["accepted"] = [];
    const rejected: TentativeAction[] = [];

    for (
      let offset = 0;
      offset < pending.length;
      offset += MAX_COMMAND_BATCH_SIZE
    ) {
      const batch = pending.slice(offset, offset + MAX_COMMAND_BATCH_SIZE);
      let response: Response;
      let raw: unknown;
      request.writing = true;
      try {
        response = await fetch(
          `/api/v1/households/${householdId}/commands`,
          {
            method: "POST",
            signal: controller.signal,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              commands: batch.map((action) => action.envelope),
            }),
          },
        );
        if (response.status === 429 || response.status >= 500) break;
        raw = await response.json();
      } catch (error) {
        if (isInterruptedRequest(error)) {
          break;
        }
        throw error;
      } finally {
        request.writing = false;
      }
      if (!response.ok) {
        const failure = endpointErrorSchema.parse(raw);
        if (response.status === 404 && failure.error.code === "HOUSEHOLD_NOT_FOUND") {
          await clearHouseholdDeviceData(guardianId, householdId);
          return emptySynchronizationResult();
        }
        throw new Error(failure.error.message);
      }
      const result = syncResponseSchema.parse(raw);
      const batchOutcomes = new Map<string, SubmissionOutcome>(
        result.data.outcomes.map((outcome) => [
          outcome.commandId,
          outcome.status === "ACCEPTED"
            ? { status: "ACCEPTED", result: outcome.result }
            : { status: "REJECTED", error: outcome.error },
        ]),
      );
      batchOutcomes.forEach((outcome, commandId) =>
        outcomes.set(commandId, outcome),
      );
      const deletion = batch.find((action) =>
        action.envelope.type === "HOUSEHOLD_DELETE" &&
        batchOutcomes.get(action.envelope.commandId)?.status === "ACCEPTED");
      if (deletion) {
        const outcome = batchOutcomes.get(deletion.envelope.commandId);
        if (outcome?.status !== "ACCEPTED") {
          throw new Error("The Household deletion outcome could not be read safely.");
        }
        const receipt = z.object({
          data: z.object({ deletedHouseholdId: z.literal(householdId) }),
        }).parse(outcome.result);
        await clearHouseholdDeviceData(guardianId, receipt.data.deletedHouseholdId);
        return {
          outcomes,
          accepted: [...accepted, { action: deletion, result: outcome.result }],
          rejected,
          hasChanges: false,
          didPullChanges: false,
          cacheUpdate: Promise.resolve(""),
        };
      }

      const latest = readQueue(storageKey);
      const nextActions = latest.actions.flatMap((action) => {
        const outcome = batchOutcomes.get(action.envelope.commandId);
        if (!outcome) {
          return [action];
        }
        if (outcome.status === "ACCEPTED") {
          accepted.push({ action, result: outcome.result });
          return [];
        }
        if (outcome.status === "REJECTED") {
          const rejectedAction = {
            ...action,
            status: "REJECTED" as const,
            rejection: outcome.error,
          };
          rejected.push(rejectedAction);
          return [rejectedAction];
        }
        return [action];
      });
      writeQueue(storageKey, { ...latest, actions: nextActions }, generation);
      announceQueueChange();
    }

    const cacheUpdate = [...outcomes.values()].some(
      (outcome) => outcome.status === "ACCEPTED",
    )
      ? cacheAuthorizedHouseholdView({
          guardianId,
          householdId,
        }).then(
          () => "",
          (error) =>
            navigator.onLine && !(error instanceof TypeError)
              ? "Actions were accepted, but the offline Household view could not be updated."
              : "",
        )
      : Promise.resolve("");
    const beforePull = readQueue(storageKey);
    const pulled = await pullHouseholdChanges(
      guardianId,
      householdId,
      controller.signal,
      beforePull.cursor,
      new Set(outcomes.keys()),
    );
    if (isHouseholdRemoved(guardianId, householdId)) {
      return { outcomes, accepted, rejected, hasChanges: false, didPullChanges: false, cacheUpdate };
    }
    const latest = readQueue(storageKey);
    writeQueue(storageKey, {
      ...latest,
      ...(pulled?.cursor || latest.cursor
        ? { cursor: pulled?.cursor ?? latest.cursor }
        : {}),
    }, generation);
    announceQueueChange();
    return {
      outcomes,
      accepted,
      rejected,
      hasChanges: pulled?.hasChanges ?? false,
      didPullChanges: pulled !== undefined,
      cacheUpdate,
    };
  };

  const tracked = run().then((result) => {
    synchronizationListeners.get(storageKey)?.forEach((listener) => listener(result));
    return result;
  }).finally(() => {
    synchronizationRequests.delete(storageKey);
    queueSynchronizations.delete(storageKey);
    activeQueueSynchronizations.delete(tracked);
  });
  queueSynchronizations.set(storageKey, tracked);
  activeQueueSynchronizations.add(tracked);
  return tracked;
}

function orderPendingActions(actions: TentativeAction[]) {
  const pendingIds = new Set(
    actions.map((action) => action.envelope.commandId),
  );
  const processed = new Set<string>();
  const remaining = [...actions];
  const ordered: TentativeAction[] = [];

  while (remaining.length > 0) {
    const readyIndex = remaining.findIndex((action) =>
      action.envelope.causalPredecessorIds.every(
        (predecessorId) =>
          !pendingIds.has(predecessorId) || processed.has(predecessorId),
      ),
    );
    if (readyIndex === -1) {
      return undefined;
    }
    const [ready] = remaining.splice(readyIndex, 1);
    if (!ready) {
      return undefined;
    }
    ordered.push(ready);
    processed.add(ready.envelope.commandId);
  }

  return ordered;
}

function emptySynchronizationResult(): QueueSynchronizationResult {
  return {
    outcomes: new Map(),
    accepted: [],
    rejected: [],
    hasChanges: false,
    didPullChanges: false,
    cacheUpdate: Promise.resolve(""),
  };
}

async function pullHouseholdChanges(
  guardianId: string,
  householdId: string,
  signal: AbortSignal,
  cursor?: string,
  ignoredCommandIds = new Set<string>(),
) {
  let nextCursor = cursor;
  let hasChanges = false;
  let hasMore: boolean;
  do {
    const url = new URL(
      `/api/v1/households/${householdId}/changes`,
      window.location.origin,
    );
    if (nextCursor) {
      url.searchParams.set("cursor", nextCursor);
    }
    let response: Response;
    let raw: unknown;
    try {
      response = await fetch(url, { signal });
      if (response.status === 429 || response.status >= 500) return undefined;
      raw = await response.json();
    } catch (error) {
      if (isInterruptedRequest(error)) {
        return undefined;
      }
      throw error;
    }
    if (!response.ok) {
      const failure = endpointErrorSchema.parse(raw);
      if (response.status === 404 && failure.error.code === "HOUSEHOLD_NOT_FOUND") {
        await clearHouseholdDeviceData(guardianId, householdId);
        return undefined;
      }
      throw new Error(failure.error.message);
    }
    const changes = changesResponseSchema.parse(raw);
    hasChanges ||= changes.data.changes.some((change) =>
      !ignoredCommandIds.has(change.id),
    );
    if (changes.data.hasMore && changes.data.cursor === nextCursor) {
      throw new Error("Household synchronization did not advance. Try again.");
    }
    nextCursor = changes.data.cursor;
    hasMore = changes.data.hasMore;
  } while (hasMore);
  return { cursor: nextCursor, hasChanges };
}

function isInterruptedRequest(error: unknown) {
  return error instanceof TypeError ||
    (error instanceof DOMException && error.name === "AbortError");
}

export function tentativeQueueKey(guardianId: string, householdId: string) {
  return `thrive-bank:${guardianId}:${householdId}:tentative-actions`;
}

export function hasUnsentTentativeActions(guardianId: string) {
  const prefix = `thrive-bank:${guardianId}:`;
  for (let index = 0; index < localStorage.length; index += 1) {
    const key = localStorage.key(index);
    if (!key?.startsWith(prefix) || !key.endsWith(":tentative-actions")) {
      continue;
    }
    let queue: QueueState;
    try {
      queue = readQueue(key);
    } catch (error) {
      if (error instanceof QueueReadError) {
        return true;
      }
      throw error;
    }
    if (queue.actions.some((action) => action.status === "TENTATIVE")) {
      return true;
    }
  }
  return false;
}

export async function clearGuardianDeviceData(guardianId: string) {
  revokeDeviceSession();
  abortGuardianRequests(guardianId, true);
  await Promise.allSettled([...activeQueueSynchronizations]);
  await stopAuthorizedHouseholdCaching();
  const prefix = `thrive-bank:${guardianId}:`;
  const keys = Array.from(
    { length: localStorage.length },
    (_, index) => localStorage.key(index),
  ).filter(
    (key): key is string =>
      Boolean(
        key &&
          (key.startsWith(prefix) || key.startsWith(`thrive-bank:removed:${guardianId}:`) ||
            /^thrive-bank:[^:]+:tentative-(awards|redemptions|bank-days|corrections)$/u.test(
              key,
            )),
      ),
  );
  keys.forEach((key) => localStorage.removeItem(key));
  await Promise.all(
    (await caches.keys())
      .filter((key) => key.startsWith("thrive-bank-"))
      .map((key) => caches.delete(key)),
  );
  announceQueueChange();
}

async function clearHouseholdDeviceData(guardianId: string, householdId: string) {
  markHouseholdRemoved(guardianId, householdId);
  const prefix = `thrive-bank:${guardianId}:${householdId}:`;
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(prefix)) localStorage.removeItem(key);
  }
  await removeAuthorizedHouseholdCache(guardianId, householdId);
  announceQueueChange();
  announceHouseholdRemoved();
}

class QueueReadError extends Error {}

function readQueue(storageKey: string): QueueState {
  const serialized = localStorage.getItem(storageKey);
  if (!serialized) return { version: 1, actions: [] };
  try {
    const value: unknown = JSON.parse(serialized);
    return queueSchema.parse(value);
  } catch (error) {
    throw new QueueReadError(queueErrorMessage(error), { cause: error });
  }
}

function writeQueue(storageKey: string, queue: QueueState, generation: string | null) {
  assertDeviceSessionGeneration(generation);
  const [, guardianId, householdId] = storageKey.split(":");
  assertHouseholdActive(guardianId, householdId);
  localStorage.setItem(storageKey, JSON.stringify(queue));
}

function announceQueueChange() {
  window.dispatchEvent(new Event("thrive-bank:tentative-actions"));
}

function queueErrorMessage(error: unknown) {
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return "Stored Tentative Actions could not be read safely.";
  }
  if (error instanceof DOMException) {
    return "Tentative Actions could not be stored on this device.";
  }
  if (error instanceof Error) {
    return error.message;
  }
  return "Tentative Actions could not be synchronized.";
}
