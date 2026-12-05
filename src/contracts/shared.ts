import { z } from "zod";

export const errorDetailSchema = z.object({
  code: z.string(),
  message: z.string(),
});
export const errorResponseSchema = z.object({ error: errorDetailSchema });
export const childLedgerPositionSchema = z.object({
  id: z.uuid(),
  displayName: z.string(),
  availableStars: z.number().int().nonnegative(),
  reservedStars: z.number().int().nonnegative(),
});
export const guardianAttributionSchema = z.object({
  id: z.string(),
  displayName: z.string(),
});
export const bankDayStatusSchema = z.enum(["NOT_DUE", "DUE", "OVERDUE"]);
