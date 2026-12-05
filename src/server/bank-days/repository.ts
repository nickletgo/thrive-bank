import { randomUUID } from "node:crypto";

import { and, desc, eq, gt, gte, lte, sql } from "drizzle-orm";

import type { database } from "@/server/db";
import {
  type DatabaseTransaction,
  runInTransaction,
} from "@/server/db/transaction";
import {
  bankDayCompletion,
  catalogReward,
  childProfile,
  household,
  ledgerEntry,
  redemption,
} from "@/server/db/schema";
import { sumAvailableStars, sumReservedStars } from "@/server/redemptions/repository";
import { bankDayStatusFor, currentBankDayBoundary } from "./calendar";
import { lockOwnedHousehold } from "@/server/households/locking";
import type {
  BankDayReview,
  BankDayCompletionResult,
  CompleteBankDayInput,
} from "./contract";

type Database = typeof database.db;
type Db = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];

export type BankDayError =
  | "CHILD_PROFILE_NOT_FOUND"
  | "BANK_DAY_NOT_DUE"
  | "BANK_DAY_REDEMPTION_NOT_FOUND"
  | "COMMAND_ID_CONFLICT";

export async function readBankDay(
  db: Db,
  householdId: string,
  guardianId: string,
  childProfileId: string,
  now: Date,
): Promise<BankDayReview | undefined> {
  const [owned] = await db
    .select({
      child: childProfile,
      timeZone: household.timeZone,
      bankDay: household.bankDay,
    })
    .from(childProfile)
    .innerJoin(
      household,
      and(
        eq(household.id, childProfile.householdId),
        eq(household.ownerGuardianId, guardianId),
      ),
    )
    .where(
      and(
        eq(childProfile.id, childProfileId),
        eq(childProfile.householdId, householdId),
        sql`${childProfile.archivedAt} is null`,
      ),
    )
    .limit(1);
  if (!owned) {
    return undefined;
  }

  const [lastCompletion] = await db
    .select()
    .from(bankDayCompletion)
    .where(eq(bankDayCompletion.childProfileId, childProfileId))
    .orderBy(desc(bankDayCompletion.completedAt))
    .limit(1);
  const { boundary } = currentBankDayBoundary(
    now,
    owned.timeZone,
    owned.bankDay,
  );
  const status = bankDayStatusFor(
    owned.child.createdAt,
    lastCompletion?.scheduledFor,
    now,
    owned.timeZone,
    owned.bankDay,
  );
  const reviewStartedAt = lastCompletion?.completedAt ?? owned.child.createdAt;

  const awards = await db
    .select()
    .from(ledgerEntry)
    .where(
      and(
        eq(ledgerEntry.childProfileId, childProfileId),
        eq(ledgerEntry.type, "STAR_AWARD"),
        gt(ledgerEntry.acceptedAt, reviewStartedAt),
        lte(ledgerEntry.acceptedAt, now),
      ),
    )
    .orderBy(ledgerEntry.acceptedAt);
  const pending = await db
    .select()
    .from(redemption)
    .where(
      and(
        eq(redemption.childProfileId, childProfileId),
        eq(redemption.status, "PENDING"),
      ),
    )
    .orderBy(redemption.createdAt);
  const upcoming = await db
    .select()
    .from(catalogReward)
    .where(
      and(
        eq(catalogReward.householdId, householdId),
        sql`${catalogReward.scheduledChangeType} is not null`,
      ),
    )
    .orderBy(catalogReward.createdAt);

  return {
    status,
    scheduledFor: status === "NOT_DUE" ? null : boundary.toISOString(),
    reviewStartedAt: reviewStartedAt.toISOString(),
    lastCompletedAt: lastCompletion?.completedAt.toISOString() ?? null,
    childProfile: {
      id: owned.child.id,
      displayName: owned.child.displayName,
      availableStars: await sumAvailableStars(db, childProfileId),
      reservedStars: await sumReservedStars(db, childProfileId),
    },
    starAwards: awards.map((entry) => ({
      id: entry.id,
      amount: entry.starDelta,
      note: entry.note!,
      acceptedAt: entry.acceptedAt.toISOString(),
    })),
    pendingRedemptions: pending.map((item) => ({
      id: item.id,
      rewardName: item.rewardName,
      price: item.price,
      createdAt: item.createdAt.toISOString(),
    })),
    upcomingCatalogChanges: upcoming.map((reward) => ({
      rewardId: reward.id,
      rewardName: reward.name,
      type: reward.scheduledChangeType as "PRICE_CHANGE" | "REMOVAL",
      ...(reward.scheduledPrice ? { price: reward.scheduledPrice } : {}),
      effectiveAt: reward.scheduledEffectiveAt!.toISOString(),
    })),
  };
}

export async function completeBankDay(
  db: Database,
  householdId: string,
  guardianId: string,
  childProfileId: string,
  input: CompleteBankDayInput,
  now: Date,
  transaction?: DatabaseTransaction,
) {
  return runInTransaction(db, transaction, async (tx) => {
    if (!(await lockOwnedHousehold(tx, householdId, guardianId))) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${input.commandId}))`,
    );
    const signature = JSON.stringify({ childProfileId, ...input });
    const [previous] = await tx
      .select()
      .from(bankDayCompletion)
      .where(eq(bankDayCompletion.commandId, input.commandId))
      .limit(1);
    if (previous) {
      if (
        previous.householdId !== householdId ||
        previous.guardianId !== guardianId ||
        previous.requestSignature !== signature
      ) {
        return { ok: false as const, error: "COMMAND_ID_CONFLICT" as const };
      }
      return {
        ok: true as const,
        replayed: true,
        result: previous.result as BankDayCompletionResult,
      };
    }

    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${childProfileId}))`,
    );
    const review = await readBankDay(
      tx,
      householdId,
      guardianId,
      childProfileId,
      now,
    );
    if (!review) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }
    if (review.status === "NOT_DUE" || !review.scheduledFor) {
      return { ok: false as const, error: "BANK_DAY_NOT_DUE" as const };
    }
    if (input.choice === "REDEEM") {
      const [chosenRedemption] = await tx
        .select({ id: redemption.id })
        .from(redemption)
        .where(
          and(
            eq(redemption.id, input.redemptionId!),
            eq(redemption.householdId, householdId),
            eq(redemption.childProfileId, childProfileId),
            eq(redemption.status, "PENDING"),
            gte(redemption.createdAt, new Date(review.scheduledFor)),
          ),
        )
        .limit(1);
      if (!chosenRedemption) {
        return {
          ok: false as const,
          error: "BANK_DAY_REDEMPTION_NOT_FOUND" as const,
        };
      }
    }

    const completion = {
      id: randomUUID(),
      commandId: input.commandId,
      childProfileId,
      choice: input.choice,
      redemptionId: input.redemptionId ?? null,
      scheduledFor: new Date(review.scheduledFor),
      reviewStartedAt: new Date(review.reviewStartedAt),
      completedAt: now,
    };
    const result = completionResult(completion, review);
    await tx
      .insert(bankDayCompletion)
      .values({
        id: completion.id,
        commandId: completion.commandId,
        householdId,
        childProfileId,
        guardianId,
        scheduledFor: completion.scheduledFor,
        reviewStartedAt: completion.reviewStartedAt,
        choice: completion.choice,
        redemptionId: completion.redemptionId,
        requestSignature: signature,
        result,
        completedAt: completion.completedAt,
      })
      .returning();
    return {
      ok: true as const,
      replayed: false,
      result,
    };
  });
}

function completionResult(
  completion: Pick<
    typeof bankDayCompletion.$inferSelect,
    | "id"
    | "commandId"
    | "childProfileId"
    | "choice"
    | "redemptionId"
    | "scheduledFor"
    | "reviewStartedAt"
    | "completedAt"
  >,
  review: BankDayReview,
): BankDayCompletionResult {
  return {
    data: {
      completion: {
        id: completion.id,
        commandId: completion.commandId,
        childProfileId: completion.childProfileId,
        choice: completion.choice as "KEEP" | "REDEEM",
        redemptionId: completion.redemptionId,
        scheduledFor: completion.scheduledFor.toISOString(),
        reviewStartedAt: completion.reviewStartedAt.toISOString(),
        completedAt: completion.completedAt.toISOString(),
      },
      childProfile: {
        ...review.childProfile,
        bankDayStatus: "NOT_DUE" as const,
      },
    },
  };
}
