import { starLedgerHandlers } from "@/server/star-ledger/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string; ledgerEntryId: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  const { householdId, ledgerEntryId } = await context.params;
  return starLedgerHandlers.acknowledgeError(
    request,
    householdId,
    ledgerEntryId,
  );
}
