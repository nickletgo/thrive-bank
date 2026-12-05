import { z } from "zod";
import { bankDayStatusSchema, childLedgerPositionSchema } from "@/contracts/shared";

const bankDayBody = z
  .object({
    commandId: z.uuid(),
    choice: z.enum(["KEEP", "REDEEM"]),
    redemptionId: z.uuid().optional(),
    acknowledgments: z
      .object({
        starAwards: z.literal(true),
        pendingRedemptions: z.literal(true),
        balances: z.literal(true),
        upcomingCatalogChanges: z.literal(true),
      })
      .strict(),
  })
  .strict();

export const completeBankDayBody = z.discriminatedUnion("choice", [
  bankDayBody.extend({ choice: z.literal("KEEP"), redemptionId: z.never().optional() }),
  bankDayBody.extend({ choice: z.literal("REDEEM"), redemptionId: z.uuid() }),
]);

export type CompleteBankDayInput = z.infer<typeof completeBankDayBody>;
export const bankDayReviewSchema = z.object({
  status: bankDayStatusSchema,
  scheduledFor: z.iso.datetime().nullable(),
  reviewStartedAt: z.iso.datetime(),
  lastCompletedAt: z.iso.datetime().nullable(),
  childProfile: childLedgerPositionSchema,
  starAwards: z.array(z.object({
    id: z.uuid(),
    amount: z.number().int().positive(),
    note: z.string(),
    acceptedAt: z.iso.datetime(),
  })),
  pendingRedemptions: z.array(z.object({
    id: z.uuid(),
    rewardName: z.string(),
    price: z.number().int().positive(),
    createdAt: z.iso.datetime(),
  })),
  upcomingCatalogChanges: z.array(z.object({
    rewardId: z.uuid(),
    rewardName: z.string(),
    type: z.enum(["PRICE_CHANGE", "REMOVAL"]),
    price: z.number().int().positive().optional(),
    effectiveAt: z.iso.datetime(),
  })),
});
export const bankDayResponseSchema = z.object({
  data: z.object({ bankDay: bankDayReviewSchema }),
});
export const bankDayCompletionResultSchema = z.object({
  data: z.object({
    completion: z.object({
      id: z.uuid(),
      commandId: z.uuid(),
      childProfileId: z.uuid(),
      choice: z.enum(["KEEP", "REDEEM"]),
      redemptionId: z.uuid().nullable(),
      scheduledFor: z.iso.datetime(),
      reviewStartedAt: z.iso.datetime(),
      completedAt: z.iso.datetime(),
    }),
    childProfile: childLedgerPositionSchema.extend({
      bankDayStatus: z.literal("NOT_DUE"),
    }),
  }),
});
export type BankDayStatus = z.infer<typeof bankDayStatusSchema>;
export type BankDayReview = z.infer<typeof bankDayReviewSchema>;
export type BankDayCompletionResult = z.infer<typeof bankDayCompletionResultSchema>;
