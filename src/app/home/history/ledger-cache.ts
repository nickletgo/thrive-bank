"use client";

import {
  childLedgerDataSchema,
  householdLedgerChangesSchema,
  type ChildLedgerResult,
  type HouseholdLedgerChanges,
} from "@/server/star-ledger/contract";
import {
  assertDeviceSessionGeneration,
  deviceSessionGeneration,
} from "../device-session";
import { assertHouseholdActive } from "../household-device";

type LedgerState = ChildLedgerResult["data"];

function ledgerKey(guardianId: string, householdId: string, childId: string) {
  return `thrive-bank:${guardianId}:${householdId}:${childId}:history`;
}

export function retainHouseholdHistory(guardianId: string, householdId: string) {
  const guardianPrefix = `thrive-bank:${guardianId}:`;
  const householdPrefix = `${guardianPrefix}${householdId}:`;
  for (const key of Object.keys(localStorage)) {
    if (key.startsWith(guardianPrefix) && key.endsWith(":history") &&
      !key.startsWith(householdPrefix)) {
      localStorage.removeItem(key);
    }
  }
}

function readLedger(guardianId: string, householdId: string, childId: string) {
  const stored = localStorage.getItem(ledgerKey(guardianId, householdId, childId));
  if (!stored) {
    return undefined;
  }
  const ledger = childLedgerDataSchema.parse(JSON.parse(stored));
  if (ledger.childProfile.id !== childId) {
    throw new Error("Saved History does not match this Child Profile.");
  }
  return ledger;
}

function saveLedger(
  guardianId: string,
  householdId: string,
  ledger: LedgerState,
  generation: string | null,
) {
  assertDeviceSessionGeneration(generation);
  assertHouseholdActive(guardianId, householdId);
  if (new URL(location.href).searchParams.get("household") !== householdId) {
    return;
  }
  retainHouseholdHistory(guardianId, householdId);
  localStorage.setItem(
    ledgerKey(guardianId, householdId, ledger.childProfile.id),
    JSON.stringify(ledger),
  );
}

function applyChanges(ledger: LedgerState, changes: HouseholdLedgerChanges): LedgerState {
  const entries = [...ledger.ledgerEntries];
  for (const change of changes.ledgerChanges) {
    if (change.childProfileId !== ledger.childProfile.id) {
      continue;
    }
    const index = entries.findIndex((entry) => entry.id === change.entry.id);
    if (index === -1) {
      entries.unshift(change.entry);
    } else {
      entries[index] = change.entry;
    }
    const originalId = change.entry.correctedEntry?.id;
    if (originalId &&
      (change.entry.type === "CORRECTION" || change.entry.type === "ERROR_ACKNOWLEDGMENT")) {
      const originalIndex = entries.findIndex((entry) => entry.id === originalId);
      if (originalIndex !== -1) {
        entries[originalIndex] = {
          ...entries[originalIndex],
          resolution: { id: change.entry.id, type: change.entry.type },
        };
      }
    }
  }
  return {
    cursor: changes.cursor,
    childProfile: changes.childProfiles.find((child) => child.id === ledger.childProfile.id)
      ?? ledger.childProfile,
    ledgerEntries: entries,
    recentAwardNotes: [...new Set(entries.flatMap((entry) =>
      entry.type === "STAR_AWARD" && entry.note ? [entry.note] : [],
    ))].slice(0, 5),
  };
}

export async function synchronizeChildHistory(
  guardianId: string,
  householdId: string,
  childId: string,
) {
  const generation = deviceSessionGeneration();
  assertHouseholdActive(guardianId, householdId);
  let initial = readLedger(guardianId, householdId, childId);
  if (!initial) {
    const response = await fetch(
      `/api/v1/households/${householdId}/child-profiles/${childId}/ledger`,
    );
    if (!response.ok) {
      throw new Error("That Child Profile's History is not available.");
    }
    const body: unknown = await response.json();
    if (typeof body !== "object" || body === null || !("data" in body)) {
      throw new Error("The History response could not be read safely.");
    }
    initial = childLedgerDataSchema.parse(body.data);
    if (initial.childProfile.id !== childId) {
      throw new Error("The History response does not match this Child Profile.");
    }
    saveLedger(guardianId, householdId, initial, generation);
  }
  let ledger = initial;
  try {
    let hasMore: boolean;
    do {
      const query = new URLSearchParams({ cursor: ledger.cursor });
      const response = await fetch(`/api/v1/households/${householdId}/changes?${query}`);
      if (!response.ok) {
        throw new Error("History changes could not be synchronized. Try again.");
      }
      const body: unknown = await response.json();
      if (typeof body !== "object" || body === null || !("data" in body)) {
        throw new Error("The History changes could not be read safely.");
      }
      const changes = householdLedgerChangesSchema.parse(body.data);
      if (changes.hasMore && changes.cursor === ledger.cursor) {
        throw new Error("History synchronization did not advance. Try again.");
      }
      ledger = applyChanges(ledger, changes);
      hasMore = changes.hasMore;
    } while (hasMore);
  } catch (error) {
    if (error instanceof TypeError) {
      assertDeviceSessionGeneration(generation);
      return { ledger: initial, offline: true };
    }
    throw error;
  }
  saveLedger(guardianId, householdId, ledger, generation);
  return { ledger, offline: false };
}
