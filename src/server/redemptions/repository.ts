import { randomUUID } from "node:crypto";

import { and, desc, eq, sql } from "drizzle-orm";

import type { database } from "@/server/db";
import {
  type DatabaseTransaction,
  runInTransaction,
} from "@/server/db/transaction";
import {
  catalogReward,
  childProfile,
  household,
  ledgerEntry,
  redemption,
  user,
} from "@/server/db/schema";
import { applyScheduledChanges } from "@/server/catalog/repository";
import { nextLedgerChangeSequence } from "@/server/sync/sequence";
import { lockOwnedHousehold } from "@/server/households/locking";
import type {
  CancelRedemptionInput,
  CreateRedemptionInput,
  FulfillRedemptionInput,
  RedemptionCommandResult,
  RedemptionLedgerEntryView,
  RedemptionStatus,
  RedemptionView,
} from "./contract";

type Database = typeof database.db;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type RedemptionRow = typeof redemption.$inferSelect;

export type CreateRedemptionError =
  | "CHILD_PROFILE_NOT_FOUND"
  | "CATALOG_REWARD_NOT_FOUND"
  | "CATALOG_REWARD_REMOVED"
  | "CATALOG_REWARD_SUSPENDED"
  | "CATALOG_REWARD_NOT_YET_ACTIVE"
  | "INSUFFICIENT_AVAILABLE_STARS"
  | "COMMAND_ID_CONFLICT";

export type ResolveRedemptionError =
  | "HOUSEHOLD_NOT_FOUND"
  | "CHILD_PROFILE_NOT_FOUND"
  | "REDEMPTION_NOT_FOUND"
  | "REDEMPTION_NOT_PENDING"
  | "COMMAND_ID_CONFLICT";

export async function listRedemptions(
  db: Database,
  householdId: string,
  guardianId: string,
  filter?: { status?: RedemptionStatus; childProfileId?: string },
) {
  const [ownedHousehold] = await db
    .select({ id: household.id })
    .from(household)
    .where(
      and(
        eq(household.id, householdId),
        eq(household.ownerGuardianId, guardianId),
      ),
    )
    .limit(1);
  if (!ownedHousehold) {
    return undefined;
  }

  const conditions = [eq(redemption.householdId, householdId)];
  if (filter?.status) {
    conditions.push(eq(redemption.status, filter.status));
  }
  if (filter?.childProfileId) {
    conditions.push(eq(redemption.childProfileId, filter.childProfileId));
  }

  const rows = await db
    .select({ redemption, childDisplayName: childProfile.displayName })
    .from(redemption)
    .innerJoin(childProfile, eq(childProfile.id, redemption.childProfileId))
    .where(and(...conditions))
    .orderBy(desc(redemption.createdAt));

  return rows.map(({ redemption, childDisplayName }) =>
    toRedemptionView(redemption, childDisplayName),
  );
}

export async function createRedemption(
  db: Database,
  householdId: string,
  guardianId: string,
  input: CreateRedemptionInput,
  now: Date,
  transaction?: DatabaseTransaction,
): Promise<
  | { ok: true; replayed: boolean; result: RedemptionCommandResult }
  | { ok: false; error: CreateRedemptionError }
> {
  return runInTransaction(db, transaction, async (tx) => {
    if (!(await lockOwnedHousehold(tx, householdId, guardianId))) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }
    const [ownedChild] = await tx
      .select({ child: childProfile, guardianDisplayName: user.name })
      .from(childProfile)
      .innerJoin(
        household,
        and(
          eq(household.id, childProfile.householdId),
          eq(household.ownerGuardianId, guardianId),
        ),
      )
      .innerJoin(user, eq(user.id, guardianId))
      .where(
        and(
          eq(childProfile.id, input.childProfileId),
          eq(childProfile.householdId, householdId),
          sql`${childProfile.archivedAt} is null`,
        ),
      )
      .limit(1)
      .for("update");

    if (!ownedChild) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }

    const [previous] = await tx
      .select({ entry: ledgerEntry, redemption })
      .from(ledgerEntry)
      .innerJoin(redemption, eq(redemption.id, ledgerEntry.redemptionId))
      .where(eq(ledgerEntry.commandId, input.commandId))
      .limit(1);

    if (previous) {
      const matches =
        previous.entry.type === "REDEMPTION_RESERVED" &&
        previous.entry.householdId === householdId &&
        previous.entry.guardianId === guardianId &&
        previous.entry.childProfileId === input.childProfileId &&
        previous.redemption.catalogRewardId === input.catalogRewardId;
      if (!matches) {
        return { ok: false as const, error: "COMMAND_ID_CONFLICT" as const };
      }
      const reservedStars = await sumReservedStars(tx, input.childProfileId);
      return {
        ok: true as const,
        replayed: true,
        result: toCommandResult(
          previous.entry,
          previous.redemption,
          ownedChild.child.displayName,
          ownedChild.guardianDisplayName,
          reservedStars,
        ),
      };
    }

    await applyScheduledChanges(tx, householdId, now);
    const [reward] = await tx
      .select()
      .from(catalogReward)
      .where(
        and(
          eq(catalogReward.id, input.catalogRewardId),
          eq(catalogReward.householdId, householdId),
        ),
      )
      .limit(1)
      .for("update");

    if (!reward) {
      return {
        ok: false as const,
        error: "CATALOG_REWARD_NOT_FOUND" as const,
      };
    }
    if (reward.removedAt) {
      return { ok: false as const, error: "CATALOG_REWARD_REMOVED" as const };
    }
    if (reward.suspendedAt) {
      return {
        ok: false as const,
        error: "CATALOG_REWARD_SUSPENDED" as const,
      };
    }
    if (reward.activeAt.getTime() > now.getTime()) {
      return {
        ok: false as const,
        error: "CATALOG_REWARD_NOT_YET_ACTIVE" as const,
      };
    }

    const availableStars = await sumAvailableStars(tx, input.childProfileId);
    if (availableStars < reward.currentPrice) {
      return {
        ok: false as const,
        error: "INSUFFICIENT_AVAILABLE_STARS" as const,
      };
    }

    const redemptionId = randomUUID();
    const availableStarsAfter = availableStars - reward.currentPrice;

    const [createdRedemption] = await tx
      .insert(redemption)
      .values({
        id: redemptionId,
        householdId,
        childProfileId: input.childProfileId,
        catalogRewardId: reward.id,
        guardianId,
        rewardName: reward.name,
        price: reward.currentPrice,
        status: "PENDING",
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    const [createdEntry] = await tx
      .insert(ledgerEntry)
      .values({
        id: randomUUID(),
        changeSequence: await nextLedgerChangeSequence(tx, householdId),
        householdId,
        childProfileId: input.childProfileId,
        guardianId,
        redemptionId,
        commandId: input.commandId,
        type: "REDEMPTION_RESERVED",
        starDelta: -reward.currentPrice,
        availableStarsAfter,
        note: reward.name,
        acceptedAt: now,
      })
      .returning();

    const reservedStars = await sumReservedStars(tx, input.childProfileId);

    return {
      ok: true as const,
      replayed: false,
      result: toCommandResult(
        createdEntry,
        createdRedemption,
        ownedChild.child.displayName,
        ownedChild.guardianDisplayName,
        reservedStars,
      ),
    };
  });
}

export async function fulfillRedemption(
  db: Database,
  householdId: string,
  guardianId: string,
  redemptionId: string,
  input: FulfillRedemptionInput,
  now: Date,
  transaction?: DatabaseTransaction,
): Promise<
  | { ok: true; replayed: boolean; result: RedemptionCommandResult }
  | { ok: false; error: ResolveRedemptionError }
> {
  return resolveRedemption(
    db,
    householdId,
    guardianId,
    redemptionId,
    input.commandId,
    now,
    transaction,
    {
      expectedType: "REDEMPTION_FULFILLED",
      matchesReplay: (entry) => (entry.note ?? undefined) === input.note,
      apply: async (tx, existing) => {
        const [updated] = await tx
          .update(redemption)
          .set({
            status: "FULFILLED",
            fulfillmentNote: input.note ?? null,
            fulfilledByGuardianId: guardianId,
            resolvedAt: now,
            updatedAt: now,
          })
          .where(eq(redemption.id, existing.id))
          .returning();
        return {
          updated,
          starDelta: 0,
          note: input.note ?? null,
        };
      },
    },
  );
}

export async function cancelRedemption(
  db: Database,
  householdId: string,
  guardianId: string,
  redemptionId: string,
  input: CancelRedemptionInput,
  now: Date,
  transaction?: DatabaseTransaction,
): Promise<
  | { ok: true; replayed: boolean; result: RedemptionCommandResult }
  | { ok: false; error: ResolveRedemptionError }
> {
  return resolveRedemption(
    db,
    householdId,
    guardianId,
    redemptionId,
    input.commandId,
    now,
    transaction,
    {
      expectedType: "REDEMPTION_CANCELLED",
      matchesReplay: (entry) => entry.note === input.reason,
      apply: async (tx, existing) => {
        const [updated] = await tx
          .update(redemption)
          .set({
            status: "CANCELLED",
            cancellationReason: input.reason,
            cancelledByGuardianId: guardianId,
            resolvedAt: now,
            updatedAt: now,
          })
          .where(eq(redemption.id, existing.id))
          .returning();
        return {
          updated,
          starDelta: existing.price,
          note: input.reason,
        };
      },
    },
  );
}

async function resolveRedemption(
  db: Database,
  householdId: string,
  guardianId: string,
  redemptionId: string,
  commandId: string,
  now: Date,
  transaction: DatabaseTransaction | undefined,
  options: {
    expectedType: "REDEMPTION_FULFILLED" | "REDEMPTION_CANCELLED";
    matchesReplay: (entry: typeof ledgerEntry.$inferSelect) => boolean;
    apply: (
      tx: Tx,
      existing: RedemptionRow,
    ) => Promise<{
      updated: RedemptionRow;
      starDelta: number;
      note: string | null;
    }>;
  },
): Promise<
  | { ok: true; replayed: boolean; result: RedemptionCommandResult }
  | { ok: false; error: ResolveRedemptionError }
> {
  return runInTransaction(db, transaction, async (tx) => {
    if (!(await lockOwnedHousehold(tx, householdId, guardianId))) {
      return { ok: false as const, error: "HOUSEHOLD_NOT_FOUND" as const };
    }
    const [ownedHousehold] = await tx
      .select({ id: household.id })
      .from(household)
      .where(
        and(
          eq(household.id, householdId),
          eq(household.ownerGuardianId, guardianId),
        ),
      )
      .limit(1);
    if (!ownedHousehold) {
      return { ok: false as const, error: "HOUSEHOLD_NOT_FOUND" as const };
    }

    const [existing] = await tx
      .select()
      .from(redemption)
      .where(
        and(
          eq(redemption.id, redemptionId),
          eq(redemption.householdId, householdId),
        ),
      )
      .limit(1)
      .for("update");
    if (!existing) {
      return { ok: false as const, error: "REDEMPTION_NOT_FOUND" as const };
    }

    const [childRow] = await tx
      .select({ child: childProfile, guardianDisplayName: user.name })
      .from(childProfile)
      .innerJoin(user, eq(user.id, guardianId))
      .where(eq(childProfile.id, existing.childProfileId))
      .limit(1)
      .for("update");

    const [previous] = await tx
      .select({ entry: ledgerEntry })
      .from(ledgerEntry)
      .where(eq(ledgerEntry.commandId, commandId))
      .limit(1);

    if (previous) {
      const matches =
        previous.entry.type === options.expectedType &&
        previous.entry.householdId === householdId &&
        previous.entry.guardianId === guardianId &&
        previous.entry.redemptionId === redemptionId &&
        options.matchesReplay(previous.entry);
      if (!matches) {
        return { ok: false as const, error: "COMMAND_ID_CONFLICT" as const };
      }
      const reservedStars = await sumReservedStars(tx, existing.childProfileId);
      return {
        ok: true as const,
        replayed: true,
        result: toCommandResult(
          previous.entry,
          existing,
          childRow!.child.displayName,
          childRow!.guardianDisplayName,
          reservedStars,
        ),
      };
    }

    if (!childRow || childRow.child.archivedAt) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }
    if (existing.status !== "PENDING") {
      return {
        ok: false as const,
        error: "REDEMPTION_NOT_PENDING" as const,
      };
    }

    const { updated, starDelta, note } = await options.apply(tx, existing);
    const availableStars = await sumAvailableStars(tx, existing.childProfileId);
    const availableStarsAfter = availableStars + starDelta;

    const [createdEntry] = await tx
      .insert(ledgerEntry)
      .values({
        id: randomUUID(),
        changeSequence: await nextLedgerChangeSequence(tx, householdId),
        householdId,
        childProfileId: existing.childProfileId,
        guardianId,
        redemptionId,
        commandId,
        type: options.expectedType,
        starDelta,
        availableStarsAfter,
        note,
        acceptedAt: now,
      })
      .returning();

    const reservedStars = await sumReservedStars(tx, existing.childProfileId);

    return {
      ok: true as const,
      replayed: false,
      result: toCommandResult(
        createdEntry,
        updated,
        childRow!.child.displayName,
        childRow!.guardianDisplayName,
        reservedStars,
      ),
    };
  });
}

export async function sumAvailableStars(db: Database | Tx, childProfileId: string) {
  const [position] = await db
    .select({
      availableStars: sql<number>`coalesce(sum(${ledgerEntry.starDelta}), 0)::integer`,
    })
    .from(ledgerEntry)
    .where(eq(ledgerEntry.childProfileId, childProfileId));
  return Number(position?.availableStars ?? 0);
}

export async function sumReservedStars(db: Database | Tx, childProfileId: string) {
  const [position] = await db
    .select({
      reservedStars: sql<number>`coalesce(sum(${redemption.price}), 0)::integer`,
    })
    .from(redemption)
    .where(
      and(
        eq(redemption.childProfileId, childProfileId),
        eq(redemption.status, "PENDING"),
      ),
    );
  return Number(position?.reservedStars ?? 0);
}

function toCommandResult(
  entry: typeof ledgerEntry.$inferSelect,
  redemptionRow: RedemptionRow,
  childDisplayName: string,
  guardianDisplayName: string,
  reservedStars: number,
): RedemptionCommandResult {
  return {
    data: {
      commandId: entry.commandId,
      childProfile: {
        id: entry.childProfileId,
        displayName: childDisplayName,
        availableStars: entry.availableStarsAfter,
        reservedStars,
      },
      redemption: toRedemptionView(redemptionRow, childDisplayName),
      ledgerEntry: toRedemptionLedgerEntryView(entry, guardianDisplayName),
    },
  };
}

function toRedemptionLedgerEntryView(
  entry: typeof ledgerEntry.$inferSelect,
  guardianDisplayName: string,
): RedemptionLedgerEntryView {
  return {
    id: entry.id,
    type: entry.type as RedemptionLedgerEntryView["type"],
    amount: entry.starDelta,
    note: entry.note,
    guardian: {
      id: entry.guardianId,
      displayName: guardianDisplayName,
    },
    acceptedAt: entry.acceptedAt.toISOString(),
  };
}

export function toRedemptionView(
  row: RedemptionRow,
  childDisplayName: string,
): RedemptionView {
  return {
    id: row.id,
    childProfileId: row.childProfileId,
    childDisplayName,
    catalogRewardId: row.catalogRewardId,
    rewardName: row.rewardName,
    price: row.price,
    status: row.status as RedemptionStatus,
    fulfillmentNote: row.fulfillmentNote,
    cancellationReason: row.cancellationReason,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    resolvedAt: row.resolvedAt ? row.resolvedAt.toISOString() : null,
  };
}
