import { z } from "zod";

import { bankDayCompletionResultSchema } from "@/server/bank-days/contract";
import { catalogRewardResponseSchema } from "@/server/catalog/contract";
import { childProfileResponseSchema } from "@/server/child-profiles/contract";
import type { OfflineCommand } from "@/server/offline-commands/contract";
import { purchaseContributionResultSchema } from "@/server/purchase-contributions/contract";
import { redemptionCommandResultSchema } from "@/server/redemptions/contract";
import {
  correctionResultSchema,
  errorAcknowledgmentResultSchema,
  starAwardResultSchema,
} from "@/server/star-ledger/contract";

export const householdDeletionResultSchema = z.object({
  data: z.object({ deletedHouseholdId: z.uuid() }),
});

// Resolve lazily because ledger changes themselves contain accepted command results.
export function getCommandResultSchemas() {
  return {
    CHILD_PROFILE_CREATE: childProfileResponseSchema,
    HOUSEHOLD_DELETE: householdDeletionResultSchema,
    CHILD_PROFILE_ARCHIVE: childProfileResponseSchema,
    CHILD_PROFILE_RESTORE: childProfileResponseSchema,
    CATALOG_REWARD_CREATE: catalogRewardResponseSchema,
    CATALOG_REWARD_CHANGE_PRICE: catalogRewardResponseSchema,
    CATALOG_REWARD_REMOVE: catalogRewardResponseSchema,
    CATALOG_REWARD_SUSPEND: catalogRewardResponseSchema,
    STAR_AWARD: starAwardResultSchema,
    REDEMPTION_CREATE: redemptionCommandResultSchema,
    REDEMPTION_FULFILL: redemptionCommandResultSchema,
    REDEMPTION_CANCEL: redemptionCommandResultSchema,
    PURCHASE_CONTRIBUTION: purchaseContributionResultSchema,
    CORRECTION: correctionResultSchema,
    ERROR_ACKNOWLEDGMENT: errorAcknowledgmentResultSchema,
    BANK_DAY_COMPLETE: bankDayCompletionResultSchema,
  } satisfies Record<OfflineCommand["type"], z.ZodType>;
}

export const commandResultSchema = z.lazy(() =>
  z.union(Object.values(getCommandResultSchemas())),
);
