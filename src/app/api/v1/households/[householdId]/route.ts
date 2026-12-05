import { householdHandlers } from "@/server/households/routes";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ householdId: string }>;
};

export async function GET(request: Request, context: RouteContext) {
  const { householdId } = await context.params;
  return householdHandlers.read(request, householdId);
}

export async function PATCH(request: Request, context: RouteContext) {
  const { householdId } = await context.params;
  return householdHandlers.update(request, householdId);
}
