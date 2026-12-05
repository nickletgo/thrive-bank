import { z } from "zod";
import { bankDayStatusSchema, childLedgerPositionSchema } from "@/contracts/shared";

export const createChildProfileBody = z
  .object({
    displayName: z
      .string()
      .transform(normalizeDisplayWhitespace)
      .pipe(z.string().min(1).max(80)),
  })
  .strict();

export const childProfileViewSchema = childLedgerPositionSchema.extend({
  archivedAt: z.iso.datetime().nullable(),
  bankDayStatus: bankDayStatusSchema,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export const childProfileResponseSchema = z.object({
  data: z.object({ childProfile: childProfileViewSchema }),
});
export const childProfileListResponseSchema = z.object({
  data: z.object({ childProfiles: z.array(childProfileViewSchema) }),
});
export type ChildProfileView = z.infer<typeof childProfileViewSchema>;
export type ChildProfileResponse = z.infer<typeof childProfileResponseSchema>;

export function normalizeDisplayName(value: string) {
  return normalizeDisplayWhitespace(value).toLocaleLowerCase("en-US");
}

function normalizeDisplayWhitespace(value: string) {
  return value.trim().replaceAll(/\s+/gu, " ");
}
