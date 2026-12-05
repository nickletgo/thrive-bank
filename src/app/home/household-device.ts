export const HOUSEHOLD_REMOVED_EVENT = "thrive-bank:household-removed";

export function householdRemovalKey(guardianId: string, householdId: string) {
  return `thrive-bank:removed:${guardianId}:${householdId}`;
}

export function isHouseholdRemoved(guardianId: string, householdId: string) {
  return localStorage.getItem(householdRemovalKey(guardianId, householdId)) !== null;
}

export function assertHouseholdActive(guardianId: string, householdId: string) {
  if (isHouseholdRemoved(guardianId, householdId)) {
    throw new Error("This Household is no longer available.");
  }
}

export function markHouseholdRemoved(guardianId: string, householdId: string) {
  // A content-free tombstone prevents suspended tabs from restoring erased data.
  localStorage.setItem(householdRemovalKey(guardianId, householdId), "1");
}

export function announceHouseholdRemoved() {
  window.dispatchEvent(new Event(HOUSEHOLD_REMOVED_EVENT));
}
