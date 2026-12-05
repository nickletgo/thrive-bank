import { z } from "zod";

import { shortNote } from "@/server/star-ledger/contract";

export const starAwardPresetInput = z.strictObject({
  amount: z.number().int().positive().max(2_147_483_647),
  note: shortNote,
});
export const starAwardPresetCreateInput = starAwardPresetInput.extend({ id: z.uuid().optional() });
export const starAwardPresetView = starAwardPresetInput.extend({ id: z.uuid() });
export type StarAwardPreset = z.infer<typeof starAwardPresetView>;

export const starAwardPresetListResponse = z.object({
  data: z.object({ presets: z.array(starAwardPresetView) }),
});
export const starAwardPresetResponse = z.object({
  data: z.object({ preset: starAwardPresetView }),
});
