import { starLedgerHandlers } from "@/server/star-ledger/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { householdId } = await context.params;
  return starLedgerHandlers.changes(request, householdId);
}
