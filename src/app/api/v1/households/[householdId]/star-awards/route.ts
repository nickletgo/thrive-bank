import { starLedgerHandlers } from "@/server/star-ledger/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  const { householdId } = await context.params;
  return starLedgerHandlers.award(request, householdId);
}
