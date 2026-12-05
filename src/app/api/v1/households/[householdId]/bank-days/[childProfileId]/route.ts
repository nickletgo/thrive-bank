import { bankDayHandlers } from "@/server/bank-days/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string; childProfileId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { householdId, childProfileId } = await context.params;
  return bankDayHandlers.read(request, householdId, childProfileId);
}

export async function POST(request: Request, context: RouteContext) {
  const { householdId, childProfileId } = await context.params;
  return bankDayHandlers.complete(request, householdId, childProfileId);
}
