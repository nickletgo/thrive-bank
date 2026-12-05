import { randomUUID } from "node:crypto";

import { and, eq, sql } from "drizzle-orm";

import type { database } from "@/server/db";
import {
  type DatabaseTransaction,
  runInTransaction,
} from "@/server/db/transaction";
import {
  childProfile,
  household,
  ledgerEntry,
  purchaseContributionCommand,
  user,
} from "@/server/db/schema";
import { sumAvailableStars, sumReservedStars } from "@/server/redemptions/repository";
import { nextLedgerChangeSequence } from "@/server/sync/sequence";
import { lockOwnedHousehold } from "@/server/households/locking";
import { convertStarsToMinorUnits } from "@/domain/purchase-contribution";
import type {
  CreatePurchaseContributionInput,
  PurchaseContributionResult,
} from "./contract";
import { purchaseContributionResultSchema } from "./contract";

type Database = typeof database.db;

export type PurchaseContributionError =
  | "CHILD_PROFILE_NOT_FOUND"
  | "INSUFFICIENT_AVAILABLE_STARS"
  | "PURCHASE_CONTRIBUTION_EXCEEDS_ITEM_PRICE"
  | "COMMAND_ID_CONFLICT";

export async function createPurchaseContribution(
  db: Database,
  householdId: string,
  guardianId: string,
  input: CreatePurchaseContributionInput,
  now: Date,
  transaction?: DatabaseTransaction,
): Promise<
  | { ok: true; replayed: boolean; result: PurchaseContributionResult }
  | { ok: false; error: PurchaseContributionError }
> {
  return runInTransaction(db, transaction, async (tx) => {
    if (!(await lockOwnedHousehold(tx, householdId, guardianId))) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }
    const [ownedHousehold] = await tx
      .select({
        household,
        guardianDisplayName: user.name,
      })
      .from(household)
      .innerJoin(user, eq(user.id, guardianId))
      .where(
        and(
          eq(household.id, householdId),
          eq(household.ownerGuardianId, guardianId),
        ),
      )
      .limit(1);
    if (!ownedHousehold) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }

    const requestSignature = JSON.stringify({
      childProfileId: input.childProfileId,
      itemDescription: input.itemDescription,
      itemPriceMinorUnits: input.itemPriceMinorUnits,
      starAmount: input.starAmount,
    });
    const [previous] = await tx
      .select()
      .from(purchaseContributionCommand)
      .where(eq(purchaseContributionCommand.commandId, input.commandId))
      .limit(1);
    if (previous) {
      const matches =
        previous.householdId === householdId &&
        previous.guardianId === guardianId &&
        previous.childProfileId === input.childProfileId &&
        previous.requestSignature === requestSignature;
      if (!matches) {
        return { ok: false as const, error: "COMMAND_ID_CONFLICT" as const };
      }
      return {
        ok: true as const,
        replayed: true,
        result: purchaseContributionResultSchema.parse(previous.result),
      };
    }

    const [ownedChild] = await tx
      .select({ child: childProfile })
      .from(childProfile)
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

    const roundedValueMinorUnits = convertStarsToMinorUnits(
      input.starAmount,
      ownedHousehold.household.conversionRateStars,
      ownedHousehold.household.conversionRateMinorUnits,
    );
    if (roundedValueMinorUnits > input.itemPriceMinorUnits) {
      return {
        ok: false as const,
        error: "PURCHASE_CONTRIBUTION_EXCEEDS_ITEM_PRICE" as const,
      };
    }

    const availableStars = await sumAvailableStars(tx, input.childProfileId);
    if (availableStars < input.starAmount) {
      return {
        ok: false as const,
        error: "INSUFFICIENT_AVAILABLE_STARS" as const,
      };
    }

    const [created] = await tx
      .insert(ledgerEntry)
      .values({
        id: randomUUID(),
        changeSequence: await nextLedgerChangeSequence(tx, householdId),
        householdId,
        childProfileId: input.childProfileId,
        guardianId,
        commandId: input.commandId,
        type: "PURCHASE_CONTRIBUTION",
        starDelta: -input.starAmount,
        availableStarsAfter: availableStars - input.starAmount,
        note: input.itemDescription,
        itemPriceMinorUnits: input.itemPriceMinorUnits,
        currency: ownedHousehold.household.currency,
        conversionRateStars: ownedHousehold.household.conversionRateStars,
        conversionRateMinorUnits:
          ownedHousehold.household.conversionRateMinorUnits,
        roundedValueMinorUnits,
        acceptedAt: now,
      })
      .returning();

    const result = await toResult(
      tx,
      created,
      ownedChild.child.displayName,
      ownedHousehold.guardianDisplayName,
    );
    await tx.insert(purchaseContributionCommand).values({
      commandId: input.commandId,
      householdId,
      guardianId,
      childProfileId: input.childProfileId,
      ledgerEntryId: created.id,
      requestSignature,
      result,
      createdAt: now,
    });

    return {
      ok: true as const,
      replayed: false,
      result,
    };
  });
}

async function toResult(
  db: Parameters<Parameters<Database["transaction"]>[0]>[0],
  entry: typeof ledgerEntry.$inferSelect,
  childDisplayName: string,
  guardianDisplayName: string,
): Promise<PurchaseContributionResult> {
  const reservedStars = await sumReservedStars(db, entry.childProfileId);
  return {
    data: {
      commandId: entry.commandId,
      childProfile: {
        id: entry.childProfileId,
        displayName: childDisplayName,
        availableStars: entry.availableStarsAfter,
        reservedStars,
      },
      purchaseContribution: {
        itemDescription: entry.note!,
        itemPriceMinorUnits: entry.itemPriceMinorUnits!,
        starAmount: -entry.starDelta,
        currency: entry.currency!,
        conversionRate: {
          stars: entry.conversionRateStars!,
          minorUnits: entry.conversionRateMinorUnits!,
        },
        roundedValueMinorUnits: entry.roundedValueMinorUnits!,
        remainingPriceMinorUnits:
          entry.itemPriceMinorUnits! - entry.roundedValueMinorUnits!,
      },
      ledgerEntry: {
        id: entry.id,
        type: "PURCHASE_CONTRIBUTION",
        amount: entry.starDelta,
        note: entry.note!,
        guardian: {
          id: entry.guardianId,
          displayName: guardianDisplayName,
        },
        acceptedAt: entry.acceptedAt.toISOString(),
      },
    },
  };
}
