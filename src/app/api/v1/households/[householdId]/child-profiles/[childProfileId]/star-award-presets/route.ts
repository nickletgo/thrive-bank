import { starAwardPresetHandlers } from "@/server/star-award-presets/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string; childProfileId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { householdId, childProfileId } = await context.params;
  return starAwardPresetHandlers.list(request, householdId, childProfileId);
}

export async function POST(request: Request, context: RouteContext) {
  const { householdId, childProfileId } = await context.params;
  return starAwardPresetHandlers.create(request, householdId, childProfileId);
}
