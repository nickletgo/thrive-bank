import { starLedgerHandlers } from "@/server/star-ledger/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string; childProfileId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { householdId, childProfileId } = await context.params;
  return starLedgerHandlers.ledger(request, householdId, childProfileId);
}
