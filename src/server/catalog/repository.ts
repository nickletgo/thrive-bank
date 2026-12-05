import { randomUUID } from "node:crypto";

import { and, asc, eq, lte, sql } from "drizzle-orm";

import type { database } from "@/server/db";
import {
  type DatabaseTransaction,
  runInTransaction,
} from "@/server/db/transaction";
import {
  catalogCommand,
  catalogReward,
  household,
} from "@/server/db/schema";
import type {
  CatalogRewardResponse,
  CatalogRewardView,
  CreateCatalogRewardInput,
  UpdateCatalogRewardInput,
} from "./contract";
import { nextEarningPeriodBoundary } from "./earning-period";

type Database = typeof database.db;
type CatalogRow = typeof catalogReward.$inferSelect;

export type CatalogError =
  | "HOUSEHOLD_NOT_FOUND"
  | "CATALOG_REWARD_NOT_FOUND"
  | "COMMAND_ID_CONFLICT";

export async function listCatalogRewards(
  db: Database,
  householdId: string,
  guardianId: string,
  now: Date,
) {
  return db.transaction(async (tx) => {
    const owned = await findOwnedHousehold(tx, householdId, guardianId);
    if (!owned) {
      return undefined;
    }
    await applyScheduledChanges(tx, householdId, now);
    const rows = await tx
      .select()
      .from(catalogReward)
      .where(eq(catalogReward.householdId, householdId))
      .orderBy(asc(catalogReward.createdAt));
    return rows.map(toCatalogRewardView);
  });
}

export async function createCatalogReward(
  db: Database,
  householdId: string,
  guardianId: string,
  input: CreateCatalogRewardInput,
  now: Date,
) {
  return db.transaction(async (tx) => {
    const owned = await findOwnedHousehold(tx, householdId, guardianId);
    if (!owned) {
      return { ok: false as const, error: "HOUSEHOLD_NOT_FOUND" as const };
    }
    await lockCommand(tx, input.commandId);
    const signature = JSON.stringify(input);
    const replay = await findReplay(
      tx,
      input.commandId,
      householdId,
      guardianId,
      signature,
    );
    if (replay) {
      return replay;
    }

    const [created] = await tx
      .insert(catalogReward)
      .values({
        id: randomUUID(),
        householdId,
        name: input.name,
        currentPrice: input.price,
        activeAt: now,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    const result: CatalogRewardResponse = {
      data: { catalogReward: toCatalogRewardView(created) },
    };
    await saveCommand(
      tx,
      input.commandId,
      householdId,
      guardianId,
      created.id,
      signature,
      result,
    );
    return { ok: true as const, replayed: false, result };
  });
}

export async function updateCatalogReward(
  db: Database,
  householdId: string,
  rewardId: string,
  guardianId: string,
  input: UpdateCatalogRewardInput,
  now: Date,
  transaction?: DatabaseTransaction,
) {
  return runInTransaction(db, transaction, async (tx) => {
    const owned = await findOwnedHousehold(tx, householdId, guardianId);
    if (!owned) {
      return { ok: false as const, error: "HOUSEHOLD_NOT_FOUND" as const };
    }
    await lockCommand(tx, input.commandId);
    const signature = JSON.stringify({ rewardId, ...input });
    const replay = await findReplay(
      tx,
      input.commandId,
      householdId,
      guardianId,
      signature,
    );
    if (replay) {
      return replay;
    }

    await applyScheduledChanges(tx, householdId, now);
    const [reward] = await tx
      .select()
      .from(catalogReward)
      .where(
        and(
          eq(catalogReward.id, rewardId),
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

    const scheduledEffectiveAt = nextEarningPeriodBoundary(
      now,
      owned.timeZone,
      owned.bankDay,
    );
    const [updated] = await tx
      .update(catalogReward)
      .set(
        input.action === "SUSPEND"
          ? { suspendedAt: now, updatedAt: now }
          : input.action === "REMOVE"
            ? {
                scheduledChangeType: "REMOVAL",
                scheduledPrice: null,
                scheduledEffectiveAt,
                updatedAt: now,
              }
            : {
                scheduledChangeType: "PRICE_CHANGE",
                scheduledPrice: input.price,
                scheduledEffectiveAt,
                updatedAt: now,
              },
      )
      .where(eq(catalogReward.id, rewardId))
      .returning();
    const result: CatalogRewardResponse = {
      data: { catalogReward: toCatalogRewardView(updated) },
    };
    await saveCommand(
      tx,
      input.commandId,
      householdId,
      guardianId,
      rewardId,
      signature,
      result,
    );
    return { ok: true as const, replayed: false, result };
  });
}

async function findOwnedHousehold(
  db: Parameters<Parameters<Database["transaction"]>[0]>[0],
  householdId: string,
  guardianId: string,
) {
  const [owned] = await db
    .select({
      timeZone: household.timeZone,
      bankDay: household.bankDay,
    })
    .from(household)
    .where(
      and(
        eq(household.id, householdId),
        eq(household.ownerGuardianId, guardianId),
      ),
    )
    .limit(1)
    .for("update");
  return owned;
}

export async function applyScheduledChanges(
  db: Parameters<Parameters<Database["transaction"]>[0]>[0],
  householdId: string,
  now: Date,
) {
  const due = await db
    .select()
    .from(catalogReward)
    .where(
      and(
        eq(catalogReward.householdId, householdId),
        lte(catalogReward.scheduledEffectiveAt, now),
      ),
    )
    .for("update");

  for (const reward of due) {
    await db
      .update(catalogReward)
      .set({
        currentPrice:
          reward.scheduledChangeType === "PRICE_CHANGE"
            ? reward.scheduledPrice!
            : reward.currentPrice,
        removedAt:
          reward.scheduledChangeType === "REMOVAL"
            ? reward.scheduledEffectiveAt
            : reward.removedAt,
        scheduledChangeType: null,
        scheduledPrice: null,
        scheduledEffectiveAt: null,
        updatedAt: now,
      })
      .where(eq(catalogReward.id, reward.id));
  }
}

async function findReplay(
  db: Parameters<Parameters<Database["transaction"]>[0]>[0],
  commandId: string,
  householdId: string,
  guardianId: string,
  signature: string,
) {
  const [command] = await db
    .select()
    .from(catalogCommand)
    .where(eq(catalogCommand.commandId, commandId))
    .limit(1);
  if (!command) {
    return undefined;
  }

  if (
    command.householdId !== householdId ||
    command.guardianId !== guardianId ||
    command.requestSignature !== signature
  ) {
    return { ok: false as const, error: "COMMAND_ID_CONFLICT" as const };
  }
  return {
    ok: true as const,
    replayed: true,
    result: command.result as CatalogRewardResponse,
  };
}

async function lockCommand(
  db: Parameters<Parameters<Database["transaction"]>[0]>[0],
  commandId: string,
) {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${commandId}, 0))`,
  );
}

async function saveCommand(
  db: Parameters<Parameters<Database["transaction"]>[0]>[0],
  commandId: string,
  householdId: string,
  guardianId: string,
  rewardId: string,
  requestSignature: string,
  result: CatalogRewardResponse,
) {
  await db.insert(catalogCommand).values({
    commandId,
    householdId,
    guardianId,
    rewardId,
    requestSignature,
    result,
  });
}

export function toCatalogRewardView(row: CatalogRow): CatalogRewardView {
  return {
    id: row.id,
    name: row.name,
    currentPrice: row.currentPrice,
    status: row.removedAt
      ? "REMOVED"
      : row.suspendedAt
        ? "SUSPENDED"
        : "ACTIVE",
    upcomingChange:
      row.scheduledChangeType === "PRICE_CHANGE"
        ? {
            type: "PRICE_CHANGE",
            price: row.scheduledPrice!,
            effectiveAt: row.scheduledEffectiveAt!.toISOString(),
          }
        : row.scheduledChangeType === "REMOVAL"
          ? {
              type: "REMOVAL",
              effectiveAt: row.scheduledEffectiveAt!.toISOString(),
            }
          : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
