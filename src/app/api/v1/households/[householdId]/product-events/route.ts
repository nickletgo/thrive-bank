import { productEventHandlers } from "@/server/product-events/routes";

export const runtime = "nodejs";

export async function GET(
  request: Request,
  context: { params: Promise<{ householdId: string }> },
) {
  const { householdId } = await context.params;
  return productEventHandlers.summary(request, householdId);
}
