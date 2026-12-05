import { householdHandlers } from "@/server/households/routes";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return householdHandlers.list(request);
}

export async function POST(request: Request) {
  return householdHandlers.create(request);
}
