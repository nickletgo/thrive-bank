import { z } from "zod";

const commandId = z.string().uuid();
const positiveInteger = z.number().int().positive().max(2_147_483_647);
export const catalogRewardDraftSchema = z.object({
  name: z.string().trim().min(1).max(80),
  price: positiveInteger,
});

export const createCatalogRewardBody = z
  .object({
    commandId,
    ...catalogRewardDraftSchema.shape,
  })
  .strict();

export const updateCatalogRewardBody = z.discriminatedUnion("action", [
  z
    .object({
      commandId,
      action: z.literal("CHANGE_PRICE"),
      price: positiveInteger,
    })
    .strict(),
  z
    .object({
      commandId,
      action: z.literal("REMOVE"),
    })
    .strict(),
  z
    .object({
      commandId,
      action: z.literal("SUSPEND"),
    })
    .strict(),
]);

export type CreateCatalogRewardInput = z.infer<
  typeof createCatalogRewardBody
>;
export type UpdateCatalogRewardInput = z.infer<
  typeof updateCatalogRewardBody
>;

export const catalogRewardViewSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  currentPrice: positiveInteger,
  status: z.enum(["ACTIVE", "SUSPENDED", "REMOVED"]),
  upcomingChange: z.discriminatedUnion("type", [
    z.object({
      type: z.literal("PRICE_CHANGE"),
      price: positiveInteger,
      effectiveAt: z.iso.datetime(),
    }),
    z.object({
      type: z.literal("REMOVAL"),
      effectiveAt: z.iso.datetime(),
    }),
  ]).nullable(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const catalogRewardResponseSchema = z.object({
  data: z.object({ catalogReward: catalogRewardViewSchema }),
});
export const catalogRewardListResponseSchema = z.object({
  data: z.object({ catalogRewards: z.array(catalogRewardViewSchema) }),
});
export type CatalogRewardView = z.infer<typeof catalogRewardViewSchema>;
export type CatalogRewardResponse = z.infer<typeof catalogRewardResponseSchema>;
