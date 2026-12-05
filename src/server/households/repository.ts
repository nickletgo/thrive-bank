import { asc, eq } from "drizzle-orm";

import type { database } from "@/server/db";
import { household } from "@/server/db/schema";
import { bankDays, type HouseholdView } from "./contract";

type Database = typeof database.db;

export async function listOwnedHouseholds(
  db: Database,
  ownerGuardianId: string,
) {
  const rows = await db
    .select()
    .from(household)
    .where(eq(household.ownerGuardianId, ownerGuardianId))
    .orderBy(asc(household.createdAt));

  return rows.map(toHouseholdView);
}

export function toHouseholdView(
  row: typeof household.$inferSelect,
): HouseholdView {
  return {
    id: row.id,
    name: row.name,
    timeZone: row.timeZone,
    bankDay: bankDays[row.bankDay]!,
    currency: row.currency,
    conversionRate: {
      stars: row.conversionRateStars,
      minorUnits: row.conversionRateMinorUnits,
    },
    awardWarningThreshold: row.awardWarningThreshold,
    role: "OWNER",
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
