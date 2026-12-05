import { z } from "zod";

export const productEventSummaryResponseSchema = z.object({
  data: z.object({
    retentionDays: z.literal(90),
    since: z.iso.datetime(),
    until: z.iso.datetime(),
    events: z.array(z.object({
      type: z.enum([
        "STAR_AWARD",
        "REDEMPTION_RESERVED",
        "REDEMPTION_FULFILLED",
        "REDEMPTION_CANCELLED",
        "PURCHASE_CONTRIBUTION",
        "CORRECTION",
        "ERROR_ACKNOWLEDGMENT",
        "BANK_DAY_COMPLETED",
      ]),
      outcome: z.literal("ACCEPTED"),
      count: z.number().int().nonnegative(),
    }).strict()),
  }).strict(),
}).strict();
export type ProductEventSummaryResponse = z.infer<typeof productEventSummaryResponseSchema>;

export const productEventMaintenanceResponseSchema = z.object({
  data: z.object({
    deleted: z.number().int().nonnegative(),
    retentionDays: z.literal(90),
  }).strict(),
}).strict();
export type ProductEventMaintenanceResponse = z.infer<typeof productEventMaintenanceResponseSchema>;
