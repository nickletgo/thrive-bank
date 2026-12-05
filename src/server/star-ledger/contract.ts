import { z } from "zod";

import { redemptionViewSchema } from "@/server/redemptions/contract";
import { childLedgerPositionSchema } from "@/contracts/shared";
import { commandResultSchema } from "@/contracts/command-results";

export const shortNote = z
  .string()
  .transform((value) => value.trim().replaceAll(/\s+/gu, " "))
  .pipe(z.string().min(1).max(120));

export const thresholdAcknowledgment = z
  .object({
    childProfileId: z.string().uuid(),
    amount: z.number().int().positive(),
    note: shortNote,
  })
  .strict();

export const createStarAwardBody = z
  .object({
    commandId: z.string().uuid(),
    childProfileId: z.string().uuid(),
    amount: z.number().int().positive(),
    note: shortNote,
    thresholdAcknowledgment: thresholdAcknowledgment.optional(),
  })
  .strict();

export type StarAwardInput = z.infer<typeof createStarAwardBody>;

export const createCorrectionBody = z
  .object({
    commandId: z.string().uuid(),
    reason: shortNote,
  })
  .strict();

export type CreateCorrectionInput = z.infer<typeof createCorrectionBody>;

export const createErrorAcknowledgmentBody = z
  .object({
    commandId: z.string().uuid(),
    reason: shortNote,
  })
  .strict();

export type CreateErrorAcknowledgmentInput = z.infer<
  typeof createErrorAcknowledgmentBody
>;

const ledgerEntryTypeSchema = z.enum([
  "STAR_AWARD", "REDEMPTION_RESERVED", "REDEMPTION_FULFILLED",
  "REDEMPTION_CANCELLED", "PURCHASE_CONTRIBUTION", "CORRECTION",
  "ERROR_ACKNOWLEDGMENT",
]);
export type LedgerEntryType = z.infer<typeof ledgerEntryTypeSchema>;

export const ledgerEntryViewSchema = z.object({
  id: z.string(),
  type: ledgerEntryTypeSchema,
  amount: z.number().int(),
  note: z.string().nullable(),
  purchaseContribution: z.object({
    itemDescription: z.string(),
    itemPriceMinorUnits: z.number().int(),
    starAmount: z.number().int(),
    currency: z.string(),
    conversionRate: z.object({ stars: z.number().int(), minorUnits: z.number().int() }),
    roundedValueMinorUnits: z.number().int(),
  }).nullable(),
  correctedEntry: z.object({
    id: z.string(),
    type: ledgerEntryTypeSchema,
    amount: z.number().int(),
  }).nullable(),
  resolution: z.object({
    id: z.string(),
    type: z.enum(["CORRECTION", "ERROR_ACKNOWLEDGMENT"]),
  }).nullable(),
  guardian: z.object({ id: z.string(), displayName: z.string() }),
  acceptedAt: z.string().datetime(),
});

export type LedgerEntryView = z.infer<typeof ledgerEntryViewSchema>;

export const childLedgerDataSchema = z.object({
  cursor: z.string().min(1),
  childProfile: childLedgerPositionSchema,
  recentAwardNotes: z.array(z.string()),
  ledgerEntries: z.array(ledgerEntryViewSchema),
});

export const householdLedgerChangesSchema = z.object({
  cursor: z.string().min(1),
  hasMore: z.boolean(),
  ledgerChanges: z.array(z.object({
    childProfileId: z.string(),
    entry: ledgerEntryViewSchema,
  })),
  childProfiles: z.array(childLedgerPositionSchema),
});

export type HouseholdLedgerChanges = z.infer<typeof householdLedgerChangesSchema>;
export const householdChangesDataSchema = householdLedgerChangesSchema.extend({
  changes: z.array(z.discriminatedUnion("type", [
    z.object({
      id: z.string(),
      type: z.literal("LEDGER_ENTRY_ACCEPTED"),
      childProfileId: z.string(),
      availableStars: z.number().int(),
      acceptedAt: z.string().datetime(),
    }),
    z.object({
      id: z.string(),
      type: z.literal("COMMAND_ACCEPTED"),
      commandType: z.string(),
      result: z.lazy(() => commandResultSchema),
      acceptedAt: z.string().datetime(),
    }),
  ])),
});
export const HOUSEHOLD_CHANGE_PAGE_SIZE = 100;

export const starAwardResultSchema = z.object({
  data: z.object({
    commandId: z.uuid(),
    childProfile: childLedgerPositionSchema,
    ledgerEntry: ledgerEntryViewSchema,
  }),
});
export const correctionResultSchema = z.object({
  data: starAwardResultSchema.shape.data.extend({
    cancelledRedemptions: z.array(redemptionViewSchema),
  }),
});
export const errorAcknowledgmentResultSchema = starAwardResultSchema;
export const childLedgerResultSchema = z.object({ data: childLedgerDataSchema });
export const changesResponseSchema = z.object({ data: householdChangesDataSchema });
export type StarAwardResult = z.infer<typeof starAwardResultSchema>;
export type CorrectionResult = z.infer<typeof correctionResultSchema>;
export type ErrorAcknowledgmentResult = z.infer<typeof errorAcknowledgmentResultSchema>;
export type ChildLedgerResult = z.infer<typeof childLedgerResultSchema>;
