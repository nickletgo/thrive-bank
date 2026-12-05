import { bankDays } from "@/server/households/contract";

export function nextHouseholdBankDay() {
  const today = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    weekday: "long",
  }).format(new Date()).toUpperCase();
  const index = bankDays.findIndex((day) => day === today);
  const next = bankDays[(index + 1) % bankDays.length];
  if (index === -1 || !next) {
    throw new Error("Could not determine a non-due Household Bank Day.");
  }
  return next;
}
