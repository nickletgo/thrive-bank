import { catalogHandlers } from "@/server/catalog/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string; rewardId: string }>;
};

export async function PATCH(request: Request, context: RouteContext) {
  const { householdId, rewardId } = await context.params;
  return catalogHandlers.update(request, householdId, rewardId);
}
