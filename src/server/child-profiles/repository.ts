import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";

import { bankDayStatusFor } from "@/server/bank-days/calendar";
import type { database } from "@/server/db";
import type { DatabaseTransaction } from "@/server/db/transaction";
import {
  bankDayCompletion,
  childProfile,
  household,
  ledgerEntry,
  redemption,
} from "@/server/db/schema";
import type { ChildProfileView } from "./contract";

type Database = typeof database.db;

export async function listActiveChildProfiles(
  db: Database,
  householdId: string,
  ownerGuardianId: string,
  now: Date = new Date(),
) {
  return listChildProfiles(db, householdId, ownerGuardianId, {}, now);
}

export async function listChildProfiles(
  db: Database | DatabaseTransaction,
  householdId: string,
  ownerGuardianId: string,
  options: { includeArchived?: boolean } = {},
  now: Date = new Date(),
) {
  const rows = await db
    .select({
      childProfile,
      availableStars: sql<number>`coalesce(sum(${ledgerEntry.starDelta}), 0)::integer`,
      timeZone: household.timeZone,
      bankDay: household.bankDay,
    })
    .from(childProfile)
    .innerJoin(
      household,
      and(
        eq(household.id, childProfile.householdId),
        eq(household.ownerGuardianId, ownerGuardianId),
      ),
    )
    .leftJoin(ledgerEntry, eq(ledgerEntry.childProfileId, childProfile.id))
    .where(
      and(
        eq(childProfile.householdId, householdId),
        options.includeArchived ? undefined : isNull(childProfile.archivedAt),
      ),
    )
    .groupBy(childProfile.id, household.timeZone, household.bankDay)
    .orderBy(asc(childProfile.createdAt));

  const childProfileIds = rows.map(({ childProfile }) => childProfile.id);
  const reservedStarsByChild = childProfileIds.length
    ? await db
        .select({
          childProfileId: redemption.childProfileId,
          reservedStars: sql<number>`coalesce(sum(${redemption.price}), 0)::integer`,
        })
        .from(redemption)
        .where(
          and(
            inArray(redemption.childProfileId, childProfileIds),
            eq(redemption.status, "PENDING"),
          ),
        )
        .groupBy(redemption.childProfileId)
    : [];
  const reservedStarsById = new Map(
    reservedStarsByChild.map(({ childProfileId, reservedStars }) => [
      childProfileId,
      Number(reservedStars),
    ]),
  );
  const latestCompletions = childProfileIds.length
    ? await db
        .selectDistinctOn([bankDayCompletion.childProfileId], {
          childProfileId: bankDayCompletion.childProfileId,
          scheduledFor: bankDayCompletion.scheduledFor,
        })
        .from(bankDayCompletion)
        .where(inArray(bankDayCompletion.childProfileId, childProfileIds))
        .orderBy(
          bankDayCompletion.childProfileId,
          desc(bankDayCompletion.scheduledFor),
        )
    : [];
  const latestScheduledByChild = new Map(
    latestCompletions.map((completion) => [
      completion.childProfileId,
      completion.scheduledFor,
    ]),
  );

  return rows.map(({ childProfile, availableStars, timeZone, bankDay }) =>
    toChildProfileView(
      childProfile,
      Number(availableStars),
      reservedStarsById.get(childProfile.id) ?? 0,
      bankDayStatusFor(
        childProfile.createdAt,
        latestScheduledByChild.get(childProfile.id),
        now,
        timeZone,
        bankDay,
      ),
    ),
  );
}

export function toChildProfileView(
  row: typeof childProfile.$inferSelect,
  availableStars = 0,
  reservedStars = 0,
  bankDayStatus: ChildProfileView["bankDayStatus"] = "NOT_DUE",
): ChildProfileView {
  return {
    id: row.id,
    displayName: row.displayName,
    archivedAt: row.archivedAt?.toISOString() ?? null,
    availableStars,
    reservedStars,
    bankDayStatus,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
