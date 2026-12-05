import { randomUUID } from "node:crypto";

import { and, asc, desc, eq, gt, inArray, or, sql } from "drizzle-orm";

import type { database } from "@/server/db";
import {
  type DatabaseTransaction,
  runInTransaction,
} from "@/server/db/transaction";
import {
  childProfile,
  household,
  ledgerEntry,
  redemption,
  user,
} from "@/server/db/schema";
import {
  sumAvailableStars,
  sumReservedStars,
  toRedemptionView,
} from "@/server/redemptions/repository";
import { nextLedgerChangeSequence } from "@/server/sync/sequence";
import { encodeHouseholdCursor } from "@/server/sync/cursor";
import { lockOwnedHousehold } from "@/server/households/locking";
import { HOUSEHOLD_CHANGE_PAGE_SIZE } from "./contract";
import type { RedemptionView } from "@/server/redemptions/contract";
import type {
  CorrectionResult,
  CreateCorrectionInput,
  CreateErrorAcknowledgmentInput,
  ErrorAcknowledgmentResult,
  LedgerEntryType,
  StarAwardInput,
  StarAwardResult,
} from "./contract";

type Database = typeof database.db;
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type RedemptionRow = typeof redemption.$inferSelect;
type LedgerEntryRow = typeof ledgerEntry.$inferSelect;

// Correction can only safely reverse entries with concrete reversal
// semantics: a Star Award (undo the addition) or a Purchase Contribution
// (undo the spend, which never risks debt). Redemption lifecycle entries
// have no safe financial reversal and remain Correction-ineligible.
const CORRECTABLE_TYPES: ReadonlySet<string> = new Set([
  "STAR_AWARD",
  "PURCHASE_CONTRIBUTION",
]);

// Resolution entries (a Correction or an Error Acknowledgment) explain an
// earlier mistake; they are never themselves correctable or acknowledgeable.
const RESOLUTION_TYPES: ReadonlySet<string> = new Set([
  "CORRECTION",
  "ERROR_ACKNOWLEDGMENT",
]);

type CorrectionCascade =
  | { feasible: true; candidates: RedemptionRow[] }
  | { feasible: false };

// Determines whether reversing `original` can be done without creating
// child debt, and if so, which pending Redemptions would need to be
// cancelled to release enough Stars. Only pending Redemptions reserved
// *after* the original entry's Ledger sequence are causally eligible: a
// Redemption reserved earlier was necessarily funded by Stars that already
// existed before this entry, not by this entry itself. Among eligible
// candidates, the newest reservations are cancelled first (last funded,
// first released).
async function resolveCorrectionCascade(
  tx: Tx,
  original: LedgerEntryRow,
  availableStars: number,
): Promise<CorrectionCascade> {
  const reversalAmount = -original.starDelta;
  if (reversalAmount >= 0) {
    return { feasible: true, candidates: [] };
  }
  const shortfall = -reversalAmount - availableStars;
  if (shortfall <= 0) {
    return { feasible: true, candidates: [] };
  }

  const causallyLaterPending = await tx
    .select({ redemption, reservedSequence: ledgerEntry.sequence })
    .from(redemption)
    .innerJoin(
      ledgerEntry,
      and(
        eq(ledgerEntry.redemptionId, redemption.id),
        eq(ledgerEntry.type, "REDEMPTION_RESERVED"),
      ),
    )
    .where(
      and(
        eq(redemption.childProfileId, original.childProfileId),
        eq(redemption.status, "PENDING"),
        gt(ledgerEntry.sequence, original.sequence),
      ),
    )
    .orderBy(desc(ledgerEntry.sequence))
    .for("update");

  const totalPending = causallyLaterPending.reduce(
    (sum, row) => sum + row.redemption.price,
    0,
  );
  if (totalPending < shortfall) {
    return { feasible: false };
  }

  const candidates: RedemptionRow[] = [];
  let released = 0;
  for (const row of causallyLaterPending) {
    if (released >= shortfall) {
      break;
    }
    candidates.push(row.redemption);
    released += row.redemption.price;
  }
  return { feasible: true, candidates };
}

export type AwardError =
  | "CHILD_PROFILE_NOT_FOUND"
  | "AWARD_THRESHOLD_ACKNOWLEDGMENT_REQUIRED"
  | "COMMAND_ID_CONFLICT";

export async function createStarAward(
  db: Database,
  householdId: string,
  guardianId: string,
  input: StarAwardInput,
  now: Date = new Date(),
  transaction?: DatabaseTransaction,
): Promise<
  | { ok: true; replayed: boolean; result: StarAwardResult }
  | { ok: false; error: AwardError }
> {
  return runInTransaction(db, transaction, async (tx) => {
    if (!(await lockOwnedHousehold(tx, householdId, guardianId))) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }
    const [ownedChild] = await tx
      .select({
        child: childProfile,
        threshold: household.awardWarningThreshold,
        guardianDisplayName: user.name,
      })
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
      .select({
        entry: ledgerEntry,
        childDisplayName: childProfile.displayName,
        guardianDisplayName: user.name,
      })
      .from(ledgerEntry)
      .innerJoin(childProfile, eq(childProfile.id, ledgerEntry.childProfileId))
      .innerJoin(user, eq(user.id, ledgerEntry.guardianId))
      .where(eq(ledgerEntry.commandId, input.commandId))
      .limit(1);

    if (previous) {
      if (
        previous.entry.householdId !== householdId ||
        previous.entry.guardianId !== guardianId ||
        previous.entry.childProfileId !== input.childProfileId ||
        previous.entry.starDelta !== input.amount ||
        previous.entry.note !== input.note
      ) {
        return { ok: false as const, error: "COMMAND_ID_CONFLICT" as const };
      }
      return {
        ok: true as const,
        replayed: true,
        result: await toAwardResult(
          tx,
          previous.entry,
          previous.childDisplayName,
          previous.guardianDisplayName,
        ),
      };
    }

    if (
      input.amount >= ownedChild.threshold &&
      !acknowledgesExactAward(input)
    ) {
      return {
        ok: false as const,
        error: "AWARD_THRESHOLD_ACKNOWLEDGMENT_REQUIRED" as const,
      };
    }

    const [position] = await tx
      .select({
        availableStars: sql<number>`coalesce(sum(${ledgerEntry.starDelta}), 0)::integer`,
      })
      .from(ledgerEntry)
      .where(eq(ledgerEntry.childProfileId, input.childProfileId));
    const availableStarsAfter =
      Number(position?.availableStars ?? 0) + input.amount;

    const [created] = await tx
      .insert(ledgerEntry)
      .values({
        id: randomUUID(),
        changeSequence: await nextLedgerChangeSequence(tx, householdId),
        householdId,
        childProfileId: input.childProfileId,
        guardianId,
        commandId: input.commandId,
        type: "STAR_AWARD",
        starDelta: input.amount,
        availableStarsAfter,
        note: input.note,
        acceptedAt: now,
      })
      .returning();

    return {
      ok: true as const,
      replayed: false,
      result: await toAwardResult(
        tx,
        created,
        ownedChild.child.displayName,
        ownedChild.guardianDisplayName,
      ),
    };
  });
}

export async function readChildLedger(
  db: Database | Tx,
  householdId: string,
  guardianId: string,
  childProfileId: string,
) {
  const [ownedChild] = await db
    .select({
      child: childProfile,
      ledgerSequence: household.ledgerChangeSequence,
      commandSequence: household.commandChangeSequence,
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
      ),
    )
    .limit(1);
  if (!ownedChild) {
    return undefined;
  }

  const rows = await db
    .select({ entry: ledgerEntry, guardianDisplayName: user.name })
    .from(ledgerEntry)
    .innerJoin(user, eq(user.id, ledgerEntry.guardianId))
    .where(eq(ledgerEntry.childProfileId, childProfileId))
    .orderBy(desc(ledgerEntry.sequence));
  const availableStars = rows.reduce(
    (total, { entry }) => total + entry.starDelta,
    0,
  );
  const reservedStars = await sumReservedStars(db, childProfileId);
  const entriesById = new Map(rows.map(({ entry }) => [entry.id, entry]));
  const resolutionByOriginalId = new Map<
    string,
    { id: string; type: "CORRECTION" | "ERROR_ACKNOWLEDGMENT" }
  >();
  for (const { entry } of rows) {
    if (entry.correctedEntryId) {
      resolutionByOriginalId.set(entry.correctedEntryId, {
        id: entry.id,
        type: entry.type as "CORRECTION" | "ERROR_ACKNOWLEDGMENT",
      });
    }
  }
  const recentAwardNotes = [
    ...new Set(
      rows
        .filter(({ entry }) => entry.type === "STAR_AWARD")
        .map(({ entry }) => entry.note!),
    ),
  ].slice(0, 5);

  return {
    cursor: encodeHouseholdCursor({
      ledger: ownedChild.ledgerSequence,
      commands: ownedChild.commandSequence,
    }),
    childProfile: {
      id: ownedChild.child.id,
      displayName: ownedChild.child.displayName,
      availableStars,
      reservedStars,
    },
    recentAwardNotes,
    ledgerEntries: rows.map(({ entry, guardianDisplayName }) => {
      const correctedOriginal = entry.correctedEntryId
        ? entriesById.get(entry.correctedEntryId)
        : undefined;
      return toLedgerEntryView(entry, guardianDisplayName, {
        correctedEntry: correctedOriginal
          ? {
              id: correctedOriginal.id,
              type: correctedOriginal.type as LedgerEntryType,
              amount: correctedOriginal.starDelta,
            }
          : null,
        resolution: resolutionByOriginalId.get(entry.id) ?? null,
      });
    }),
  };
}

export async function readHouseholdChanges(
  db: Database | Tx,
  householdId: string,
  guardianId: string,
  afterSequence: number,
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

  return db
    .select()
    .from(ledgerEntry)
    .where(
      and(
        eq(ledgerEntry.householdId, householdId),
        gt(ledgerEntry.changeSequence, afterSequence),
      ),
    )
    .orderBy(asc(ledgerEntry.changeSequence))
    .limit(HOUSEHOLD_CHANGE_PAGE_SIZE + 1);
}

export async function readLedgerChangeDetails(
  db: Database | Tx,
  householdId: string,
  entries: LedgerEntryRow[],
) {
  if (entries.length === 0) {
    return { ledgerChanges: [], childProfiles: [] };
  }
  const ids = entries.map((entry) => entry.id);
  const originalIds = entries.flatMap((entry) =>
    entry.correctedEntryId ? [entry.correctedEntryId] : [],
  );
  const linkedRows = await db
    .select({ entry: ledgerEntry, guardianDisplayName: user.name })
    .from(ledgerEntry)
    .innerJoin(user, eq(user.id, ledgerEntry.guardianId))
    .where(and(
      eq(ledgerEntry.householdId, householdId),
      or(
        inArray(ledgerEntry.id, [...ids, ...originalIds]),
        inArray(ledgerEntry.correctedEntryId, ids),
      ),
    ));
  const byId = new Map(linkedRows.map((row) => [row.entry.id, row]));
  const resolutions = new Map<string, {
    id: string; type: "CORRECTION" | "ERROR_ACKNOWLEDGMENT";
  }>();
  for (const { entry } of linkedRows) {
    if (entry.correctedEntryId &&
        (entry.type === "CORRECTION" || entry.type === "ERROR_ACKNOWLEDGMENT")) {
      resolutions.set(entry.correctedEntryId, { id: entry.id, type: entry.type });
    }
  }
  const children = await db.select({
    id: childProfile.id,
    displayName: childProfile.displayName,
  }).from(childProfile).where(and(
    eq(childProfile.householdId, householdId),
    inArray(childProfile.id, [...new Set(entries.map((entry) => entry.childProfileId))]),
  ));
  return {
    ledgerChanges: entries.map((entry) => {
      const row = byId.get(entry.id);
      if (!row) {
        throw new Error("A synchronized Ledger Entry could not be read.");
      }
      const original = entry.correctedEntryId
        ? byId.get(entry.correctedEntryId)?.entry
        : undefined;
      return {
        childProfileId: entry.childProfileId,
        entry: toLedgerEntryView(entry, row.guardianDisplayName, {
          correctedEntry: original ? {
            id: original.id,
            type: original.type as LedgerEntryType,
            amount: original.starDelta,
          } : null,
          resolution: resolutions.get(entry.id) ?? null,
        }),
      };
    }),
    childProfiles: await Promise.all(children.map(async (child) => ({
      ...child,
      availableStars: await sumAvailableStars(db, child.id),
      reservedStars: await sumReservedStars(db, child.id),
    }))),
  };
}

export type CorrectionError =
  | "HOUSEHOLD_NOT_FOUND"
  | "LEDGER_ENTRY_NOT_FOUND"
  | "CHILD_PROFILE_NOT_FOUND"
  | "LEDGER_ENTRY_TYPE_INELIGIBLE"
  | "LEDGER_ENTRY_ALREADY_REVERSED"
  | "CORRECTION_VALUE_ALREADY_CONSUMED"
  | "COMMAND_ID_CONFLICT";

export async function createCorrection(
  db: Database,
  householdId: string,
  guardianId: string,
  ledgerEntryId: string,
  input: CreateCorrectionInput,
  now: Date,
  transaction?: DatabaseTransaction,
): Promise<
  | { ok: true; replayed: boolean; result: CorrectionResult }
  | { ok: false; error: CorrectionError }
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

    const [previousCommand] = await tx
      .select({ entry: ledgerEntry })
      .from(ledgerEntry)
      .where(eq(ledgerEntry.commandId, input.commandId))
      .limit(1);
    if (previousCommand) {
      const entry = previousCommand.entry;
      const matches =
        entry.type === "CORRECTION" &&
        entry.householdId === householdId &&
        entry.guardianId === guardianId &&
        entry.correctedEntryId === ledgerEntryId &&
        entry.note === input.reason;
      if (!matches) {
        return { ok: false as const, error: "COMMAND_ID_CONFLICT" as const };
      }
      return {
        ok: true as const,
        replayed: true,
        result: await buildReplayedCorrectionResult(tx, entry, guardianId),
      };
    }

    const [originalRow] = await tx
      .select({ entry: ledgerEntry })
      .from(ledgerEntry)
      .where(
        and(
          eq(ledgerEntry.id, ledgerEntryId),
          eq(ledgerEntry.householdId, householdId),
        ),
      )
      .limit(1)
      .for("update");
    if (!originalRow) {
      return { ok: false as const, error: "LEDGER_ENTRY_NOT_FOUND" as const };
    }
    const original = originalRow.entry;

    const [childRow] = await tx
      .select({ child: childProfile, guardianDisplayName: user.name })
      .from(childProfile)
      .innerJoin(user, eq(user.id, guardianId))
      .where(eq(childProfile.id, original.childProfileId))
      .limit(1)
      .for("update");
    if (!childRow || childRow.child.archivedAt) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }

    if (!CORRECTABLE_TYPES.has(original.type)) {
      return {
        ok: false as const,
        error: "LEDGER_ENTRY_TYPE_INELIGIBLE" as const,
      };
    }

    const [existingResolution] = await tx
      .select({ entry: ledgerEntry })
      .from(ledgerEntry)
      .where(eq(ledgerEntry.correctedEntryId, original.id))
      .limit(1);
    if (existingResolution) {
      return {
        ok: false as const,
        error: "LEDGER_ENTRY_ALREADY_REVERSED" as const,
      };
    }

    const availableStars = await sumAvailableStars(
      tx,
      original.childProfileId,
    );

    const cascade = await resolveCorrectionCascade(
      tx,
      original,
      availableStars,
    );
    if (!cascade.feasible) {
      return {
        ok: false as const,
        error: "CORRECTION_VALUE_ALREADY_CONSUMED" as const,
      };
    }
    const reversalAmount = -original.starDelta;
    const cascadeCancelled = cascade.candidates;

    const cancellationReason = `Cancelled to correct an erroneous Ledger Entry: ${input.reason}`;
    const cancelledViews: RedemptionView[] = [];
    let runningAvailable = availableStars;
    for (const row of cascadeCancelled) {
      const [updated] = await tx
        .update(redemption)
        .set({
          status: "CANCELLED",
          cancellationReason,
          cancelledByGuardianId: guardianId,
          resolvedAt: now,
          updatedAt: now,
        })
        .where(eq(redemption.id, row.id))
        .returning();
      runningAvailable += row.price;
      await tx.insert(ledgerEntry).values({
        id: randomUUID(),
        changeSequence: await nextLedgerChangeSequence(tx, householdId),
        householdId,
        childProfileId: original.childProfileId,
        guardianId,
        redemptionId: row.id,
        commandId: randomUUID(),
        type: "REDEMPTION_CANCELLED",
        starDelta: row.price,
        availableStarsAfter: runningAvailable,
        note: cancellationReason,
        acceptedAt: now,
      });
      cancelledViews.push(
        toRedemptionView(updated!, childRow!.child.displayName),
      );
    }

    runningAvailable += reversalAmount;
    if (runningAvailable < 0) {
      throw new Error(
        "Correction invariant violated: Available Stars would go negative.",
      );
    }

    const [created] = await tx
      .insert(ledgerEntry)
      .values({
        id: randomUUID(),
        changeSequence: await nextLedgerChangeSequence(tx, householdId),
        householdId,
        childProfileId: original.childProfileId,
        guardianId,
        commandId: input.commandId,
        type: "CORRECTION",
        starDelta: reversalAmount,
        availableStarsAfter: runningAvailable,
        note: input.reason,
        correctedEntryId: original.id,
        acceptedAt: now,
      })
      .returning();

    const reservedStars = await sumReservedStars(
      tx,
      original.childProfileId,
    );

    return {
      ok: true as const,
      replayed: false,
      result: {
        data: {
          commandId: created!.commandId,
          childProfile: {
            id: original.childProfileId,
            displayName: childRow!.child.displayName,
            availableStars: created!.availableStarsAfter,
            reservedStars,
          },
          cancelledRedemptions: cancelledViews,
          ledgerEntry: toLedgerEntryView(
            created!,
            childRow!.guardianDisplayName,
            {
              correctedEntry: {
                id: original.id,
                type: original.type as LedgerEntryType,
                amount: original.starDelta,
              },
            },
          ),
        },
      },
    };
  });
}

export type ErrorAcknowledgmentError =
  | "HOUSEHOLD_NOT_FOUND"
  | "LEDGER_ENTRY_NOT_FOUND"
  | "CHILD_PROFILE_NOT_FOUND"
  | "LEDGER_ENTRY_TYPE_INELIGIBLE"
  | "LEDGER_ENTRY_ALREADY_REVERSED"
  | "LEDGER_ENTRY_STILL_REVERSIBLE"
  | "COMMAND_ID_CONFLICT";

export async function createErrorAcknowledgment(
  db: Database,
  householdId: string,
  guardianId: string,
  ledgerEntryId: string,
  input: CreateErrorAcknowledgmentInput,
  now: Date,
  transaction?: DatabaseTransaction,
): Promise<
  | { ok: true; replayed: boolean; result: ErrorAcknowledgmentResult }
  | { ok: false; error: ErrorAcknowledgmentError }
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

    const [previousCommand] = await tx
      .select({ entry: ledgerEntry })
      .from(ledgerEntry)
      .where(eq(ledgerEntry.commandId, input.commandId))
      .limit(1);
    if (previousCommand) {
      const entry = previousCommand.entry;
      const matches =
        entry.type === "ERROR_ACKNOWLEDGMENT" &&
        entry.householdId === householdId &&
        entry.guardianId === guardianId &&
        entry.correctedEntryId === ledgerEntryId &&
        entry.note === input.reason;
      if (!matches) {
        return { ok: false as const, error: "COMMAND_ID_CONFLICT" as const };
      }
      return {
        ok: true as const,
        replayed: true,
        result: await buildReplayedErrorAcknowledgmentResult(
          tx,
          entry,
          guardianId,
        ),
      };
    }

    const [originalRow] = await tx
      .select({ entry: ledgerEntry })
      .from(ledgerEntry)
      .where(
        and(
          eq(ledgerEntry.id, ledgerEntryId),
          eq(ledgerEntry.householdId, householdId),
        ),
      )
      .limit(1)
      .for("update");
    if (!originalRow) {
      return { ok: false as const, error: "LEDGER_ENTRY_NOT_FOUND" as const };
    }
    const original = originalRow.entry;

    const [childRow] = await tx
      .select({ child: childProfile, guardianDisplayName: user.name })
      .from(childProfile)
      .innerJoin(user, eq(user.id, guardianId))
      .where(eq(childProfile.id, original.childProfileId))
      .limit(1)
      .for("update");
    if (!childRow || childRow.child.archivedAt) {
      return { ok: false as const, error: "CHILD_PROFILE_NOT_FOUND" as const };
    }

    // Any original (non-resolution) Ledger Entry may be acknowledged: a
    // Correction or Error Acknowledgment can never itself be acknowledged.
    if (RESOLUTION_TYPES.has(original.type)) {
      return {
        ok: false as const,
        error: "LEDGER_ENTRY_TYPE_INELIGIBLE" as const,
      };
    }

    const [existingResolution] = await tx
      .select({ entry: ledgerEntry })
      .from(ledgerEntry)
      .where(eq(ledgerEntry.correctedEntryId, original.id))
      .limit(1);
    if (existingResolution) {
      return {
        ok: false as const,
        error: "LEDGER_ENTRY_ALREADY_REVERSED" as const,
      };
    }

    const availableStars = await sumAvailableStars(
      tx,
      original.childProfileId,
    );

    // An Error Acknowledgment is only valid when a Correction cannot safely
    // reverse the entry (the affected value was fulfilled or consumed).
    // Entries with no reversal semantics at all (Redemption lifecycle
    // entries) are always acknowledgeable; entries that could still be
    // reversed must go through Correction instead.
    if (CORRECTABLE_TYPES.has(original.type)) {
      const cascade = await resolveCorrectionCascade(
        tx,
        original,
        availableStars,
      );
      if (cascade.feasible) {
        return {
          ok: false as const,
          error: "LEDGER_ENTRY_STILL_REVERSIBLE" as const,
        };
      }
    }

    const [created] = await tx
      .insert(ledgerEntry)
      .values({
        id: randomUUID(),
        changeSequence: await nextLedgerChangeSequence(tx, householdId),
        householdId,
        childProfileId: original.childProfileId,
        guardianId,
        commandId: input.commandId,
        type: "ERROR_ACKNOWLEDGMENT",
        starDelta: 0,
        availableStarsAfter: availableStars,
        note: input.reason,
        correctedEntryId: original.id,
        acceptedAt: now,
      })
      .returning();

    const reservedStars = await sumReservedStars(
      tx,
      original.childProfileId,
    );

    return {
      ok: true as const,
      replayed: false,
      result: {
        data: {
          commandId: created!.commandId,
          childProfile: {
            id: original.childProfileId,
            displayName: childRow!.child.displayName,
            availableStars: created!.availableStarsAfter,
            reservedStars,
          },
          ledgerEntry: toLedgerEntryView(
            created!,
            childRow!.guardianDisplayName,
            {
              correctedEntry: {
                id: original.id,
                type: original.type as LedgerEntryType,
                amount: original.starDelta,
              },
            },
          ),
        },
      },
    };
  });
}

async function buildReplayedCorrectionResult(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  entry: typeof ledgerEntry.$inferSelect,
  guardianId: string,
): Promise<CorrectionResult> {
  const [childRow] = await tx
    .select({ child: childProfile, guardianDisplayName: user.name })
    .from(childProfile)
    .innerJoin(user, eq(user.id, guardianId))
    .where(eq(childProfile.id, entry.childProfileId))
    .limit(1);
  const [originalEntry] = await tx
    .select()
    .from(ledgerEntry)
    .where(eq(ledgerEntry.id, entry.correctedEntryId!))
    .limit(1);
  const cancelledRows = await tx
    .select()
    .from(redemption)
    .where(
      and(
        eq(redemption.childProfileId, entry.childProfileId),
        eq(redemption.cancelledByGuardianId, guardianId),
        eq(redemption.resolvedAt, entry.acceptedAt),
      ),
    );
  const reservedStars = await sumReservedStars(tx, entry.childProfileId);
  return {
    data: {
      commandId: entry.commandId,
      childProfile: {
        id: entry.childProfileId,
        displayName: childRow!.child.displayName,
        availableStars: entry.availableStarsAfter,
        reservedStars,
      },
      cancelledRedemptions: cancelledRows.map((row) =>
        toRedemptionView(row, childRow!.child.displayName),
      ),
      ledgerEntry: toLedgerEntryView(entry, childRow!.guardianDisplayName, {
        correctedEntry: originalEntry
          ? {
              id: originalEntry.id,
              type: originalEntry.type as LedgerEntryType,
              amount: originalEntry.starDelta,
            }
          : null,
      }),
    },
  };
}

async function buildReplayedErrorAcknowledgmentResult(
  tx: Parameters<Parameters<Database["transaction"]>[0]>[0],
  entry: typeof ledgerEntry.$inferSelect,
  guardianId: string,
): Promise<ErrorAcknowledgmentResult> {
  const [childRow] = await tx
    .select({ child: childProfile, guardianDisplayName: user.name })
    .from(childProfile)
    .innerJoin(user, eq(user.id, guardianId))
    .where(eq(childProfile.id, entry.childProfileId))
    .limit(1);
  const [originalEntry] = await tx
    .select()
    .from(ledgerEntry)
    .where(eq(ledgerEntry.id, entry.correctedEntryId!))
    .limit(1);
  const reservedStars = await sumReservedStars(tx, entry.childProfileId);
  return {
    data: {
      commandId: entry.commandId,
      childProfile: {
        id: entry.childProfileId,
        displayName: childRow!.child.displayName,
        availableStars: entry.availableStarsAfter,
        reservedStars,
      },
      ledgerEntry: toLedgerEntryView(entry, childRow!.guardianDisplayName, {
        correctedEntry: originalEntry
          ? {
              id: originalEntry.id,
              type: originalEntry.type as LedgerEntryType,
              amount: originalEntry.starDelta,
            }
          : null,
      }),
    },
  };
}

function acknowledgesExactAward(input: StarAwardInput) {
  return (
    input.thresholdAcknowledgment?.childProfileId === input.childProfileId &&
    input.thresholdAcknowledgment.amount === input.amount &&
    input.thresholdAcknowledgment.note === input.note
  );
}

async function toAwardResult(
  tx: Database | Parameters<Parameters<Database["transaction"]>[0]>[0],
  entry: typeof ledgerEntry.$inferSelect,
  childDisplayName: string,
  guardianDisplayName: string,
): Promise<StarAwardResult> {
  const reservedStars = await sumReservedStars(tx, entry.childProfileId);
  return {
    data: {
      commandId: entry.commandId,
      childProfile: {
        id: entry.childProfileId,
        displayName: childDisplayName,
        availableStars: entry.availableStarsAfter,
        reservedStars,
      },
      ledgerEntry: toLedgerEntryView(entry, guardianDisplayName),
    },
  };
}

function toLedgerEntryView(
  entry: typeof ledgerEntry.$inferSelect,
  guardianDisplayName: string,
  links?: {
    correctedEntry?: {
      id: string;
      type: LedgerEntryType;
      amount: number;
    } | null;
    resolution?: {
      id: string;
      type: "CORRECTION" | "ERROR_ACKNOWLEDGMENT";
    } | null;
  },
) {
  return {
    id: entry.id,
    type: entry.type as LedgerEntryType,
    amount: entry.starDelta,
    note: entry.note,
    purchaseContribution:
      entry.type === "PURCHASE_CONTRIBUTION"
        ? {
            itemDescription: entry.note!,
            itemPriceMinorUnits: entry.itemPriceMinorUnits!,
            starAmount: -entry.starDelta,
            currency: entry.currency!,
            conversionRate: {
              stars: entry.conversionRateStars!,
              minorUnits: entry.conversionRateMinorUnits!,
            },
            roundedValueMinorUnits: entry.roundedValueMinorUnits!,
          }
        : null,
    correctedEntry: links?.correctedEntry ?? null,
    resolution: links?.resolution ?? null,
    guardian: {
      id: entry.guardianId,
      displayName: guardianDisplayName,
    },
    acceptedAt: entry.acceptedAt.toISOString(),
  };
}
