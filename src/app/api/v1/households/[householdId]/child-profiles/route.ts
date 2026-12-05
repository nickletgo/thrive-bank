import { childProfileHandlers } from "@/server/child-profiles/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { householdId } = await context.params;
  return childProfileHandlers.list(request, householdId);
}

export async function POST(request: Request, context: RouteContext) {
  const { householdId } = await context.params;
  return childProfileHandlers.create(request, householdId);
}
