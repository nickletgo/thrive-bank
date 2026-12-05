import { z } from "zod";
import { childLedgerPositionSchema, guardianAttributionSchema } from "@/contracts/shared";

const commandId = z.string().uuid();
const shortNote = z
  .string()
  .transform((value) => value.trim().replaceAll(/\s+/gu, " "))
  .pipe(z.string().min(1).max(120));

export const createRedemptionBody = z
  .object({
    commandId,
    childProfileId: z.string().uuid(),
    catalogRewardId: z.string().uuid(),
  })
  .strict();

export const fulfillRedemptionBody = z
  .object({
    commandId,
    note: shortNote.optional(),
  })
  .strict();

export const cancelRedemptionBody = z
  .object({
    commandId,
    reason: shortNote,
  })
  .strict();

export type CreateRedemptionInput = z.infer<typeof createRedemptionBody>;
export type FulfillRedemptionInput = z.infer<typeof fulfillRedemptionBody>;
export type CancelRedemptionInput = z.infer<typeof cancelRedemptionBody>;

export const redemptionStatusSchema = z.enum(["PENDING", "FULFILLED", "CANCELLED"]);
export const redemptionViewSchema = z.object({
  id: z.uuid(),
  childProfileId: z.uuid(),
  childDisplayName: z.string(),
  catalogRewardId: z.uuid(),
  rewardName: z.string(),
  price: z.number().int().positive(),
  status: redemptionStatusSchema,
  fulfillmentNote: z.string().nullable(),
  cancellationReason: z.string().nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
});
export const redemptionLedgerEntryViewSchema = z.object({
  id: z.uuid(),
  type: z.enum(["REDEMPTION_RESERVED", "REDEMPTION_FULFILLED", "REDEMPTION_CANCELLED"]),
  amount: z.number().int(),
  note: z.string().nullable(),
  guardian: guardianAttributionSchema,
  acceptedAt: z.iso.datetime(),
});
export const redemptionCommandResultSchema = z.object({
  data: z.object({
    commandId: z.uuid(),
    childProfile: childLedgerPositionSchema,
    redemption: redemptionViewSchema,
    ledgerEntry: redemptionLedgerEntryViewSchema,
  }),
});
export const redemptionListResponseSchema = z.object({
  data: z.object({ redemptions: z.array(redemptionViewSchema) }),
});
export type RedemptionStatus = z.infer<typeof redemptionStatusSchema>;
export type RedemptionView = z.infer<typeof redemptionViewSchema>;
export type RedemptionLedgerEntryView = z.infer<typeof redemptionLedgerEntryViewSchema>;
export type RedemptionCommandResult = z.infer<typeof redemptionCommandResultSchema>;
export type RedemptionListResponse = z.infer<typeof redemptionListResponseSchema>;
