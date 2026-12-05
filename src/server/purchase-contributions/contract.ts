import { z } from "zod";

const normalizedDescription = z
  .string()
  .transform((value) => value.trim().replaceAll(/\s+/gu, " "))
  .pipe(z.string().min(1).max(120));

export const createPurchaseContributionBody = z
  .object({
    commandId: z.string().uuid(),
    childProfileId: z.string().uuid(),
    itemDescription: normalizedDescription,
    itemPriceMinorUnits: z.number().int().positive().safe(),
    starAmount: z.number().int().positive().safe(),
  })
  .strict();

export type CreatePurchaseContributionInput = z.infer<
  typeof createPurchaseContributionBody
>;

export const purchaseContributionResultSchema =
  z.object({
    data: z.object({
      commandId: z.string().uuid(),
      childProfile: z.object({
        id: z.string().uuid(),
        displayName: z.string(),
        availableStars: z.number().int().nonnegative(),
        reservedStars: z.number().int().nonnegative(),
      }),
      purchaseContribution: z.object({
        itemDescription: z.string(),
        itemPriceMinorUnits: z.number().int().positive(),
        starAmount: z.number().int().positive(),
        currency: z.string(),
        conversionRate: z.object({
          stars: z.number().int().positive(),
          minorUnits: z.number().int().positive(),
        }),
        roundedValueMinorUnits: z.number().int().nonnegative(),
        remainingPriceMinorUnits: z.number().int().nonnegative(),
      }),
      ledgerEntry: z.object({
        id: z.string().uuid(),
        type: z.literal("PURCHASE_CONTRIBUTION"),
        amount: z.number().int().negative(),
        note: z.string(),
        guardian: z.object({
          id: z.string(),
          displayName: z.string(),
        }),
        acceptedAt: z.string(),
      }),
    }),
  });

export type PurchaseContributionResult = z.infer<typeof purchaseContributionResultSchema>;
