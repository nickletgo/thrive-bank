import { z } from "zod";

import { catalogRewardDraftSchema } from "@/server/catalog/contract";

export const bankDays = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
] as const;

const positiveInteger = z.number().int().positive().max(2_147_483_647);

export const createHouseholdBody = z.object({
  name: z.string().trim().min(1).max(80),
  timeZone: z.string().refine(isIanaTimeZone),
  bankDay: z.enum(bankDays),
  currency: z
    .string()
    .regex(/^[A-Z]{3}$/)
    .refine(isIsoCurrency),
  conversionRate: z.object({
    stars: positiveInteger,
    minorUnits: positiveInteger,
  }),
  awardWarningThreshold: positiveInteger,
  catalogRewards: z
    .array(catalogRewardDraftSchema)
    .max(20)
    .optional(),
});

export type CreateHouseholdInput = z.infer<typeof createHouseholdBody>;

export const updateHouseholdBody = createHouseholdBody
  .pick({
    name: true,
    timeZone: true,
    bankDay: true,
    awardWarningThreshold: true,
  })
  .partial()
  .strict()
  .refine((value) => Object.keys(value).length > 0)
  .meta({ minProperties: 1 });

export const householdViewSchema = createHouseholdBody
  .omit({ catalogRewards: true })
  .extend({
    id: z.uuid(),
    role: z.literal("OWNER"),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  });
export const householdResponseSchema = z.object({
  data: z.object({ household: householdViewSchema }),
});
export const householdListResponseSchema = z.object({
  data: z.object({ households: z.array(householdViewSchema) }),
});

export type HouseholdView = z.infer<typeof householdViewSchema>;
export type HouseholdResponse = z.infer<typeof householdResponseSchema>;
export type HouseholdListResponse = z.infer<typeof householdListResponseSchema>;

function isIanaTimeZone(value: string) {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
}

function isIsoCurrency(value: string) {
  try {
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: value,
    }).format(0);
    return true;
  } catch {
    return false;
  }
}
