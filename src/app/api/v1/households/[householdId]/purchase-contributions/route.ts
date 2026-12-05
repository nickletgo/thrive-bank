import { purchaseContributionHandlers } from "@/server/purchase-contributions/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  const { householdId } = await context.params;
  return purchaseContributionHandlers.create(request, householdId);
}
