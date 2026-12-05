import { starAwardPresetHandlers } from "@/server/star-award-presets/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string; childProfileId: string; presetId: string }>;
};

export async function PATCH(request: Request, context: RouteContext) {
  const { householdId, childProfileId, presetId } = await context.params;
  return starAwardPresetHandlers.update(request, householdId, childProfileId, presetId);
}
