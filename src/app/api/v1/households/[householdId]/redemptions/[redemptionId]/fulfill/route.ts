import { redemptionHandlers } from "@/server/redemptions/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string; redemptionId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  const { householdId, redemptionId } = await context.params;
  return redemptionHandlers.fulfill(request, householdId, redemptionId);
}
