import { and, eq } from "drizzle-orm";

import type { DatabaseTransaction } from "@/server/db/transaction";
import { household } from "@/server/db/schema";

// Acquire this before command, child, ledger, or reward locks. Both queued and
// direct writes share it so deletion cannot race a write or its durable outcome.
export async function lockOwnedHousehold(
  tx: DatabaseTransaction,
  householdId: string,
  guardianId: string,
) {
  const [owned] = await tx.select().from(household)
    .where(and(
      eq(household.id, householdId),
      eq(household.ownerGuardianId, guardianId),
    ))
    .limit(1)
    .for("update");
  return owned;
}
