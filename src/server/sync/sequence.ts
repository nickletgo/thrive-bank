import { and, eq, sql } from "drizzle-orm";

import type { database } from "@/server/db";
import { household } from "@/server/db/schema";
import { encodeHouseholdCursor } from "./cursor";

type Database = typeof database.db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

export async function readHouseholdCursor(db: Database, householdId: string, guardianId: string) {
  const [position] = await db.select({
    ledger: household.ledgerChangeSequence,
    commands: household.commandChangeSequence,
  }).from(household).where(and(
    eq(household.id, householdId),
    eq(household.ownerGuardianId, guardianId),
  )).limit(1);
  return position ? encodeHouseholdCursor(position) : undefined;
}

export async function nextLedgerChangeSequence(
  tx: Transaction,
  householdId: string,
) {
  const [updated] = await tx
    .update(household)
    .set({
      ledgerChangeSequence: sql`${household.ledgerChangeSequence} + 1`,
    })
    .where(eq(household.id, householdId))
    .returning({ sequence: household.ledgerChangeSequence });
  if (!updated) {
    throw new Error("Cannot sequence a change for an unknown Household.");
  }
  return updated.sequence;
}

export async function nextCommandChangeSequence(
  tx: Transaction,
  householdId: string,
) {
  const [updated] = await tx
    .update(household)
    .set({
      commandChangeSequence: sql`${household.commandChangeSequence} + 1`,
    })
    .where(eq(household.id, householdId))
    .returning({ sequence: household.commandChangeSequence });
  if (!updated) {
    throw new Error("Cannot sequence a change for an unknown Household.");
  }
  return updated.sequence;
}
