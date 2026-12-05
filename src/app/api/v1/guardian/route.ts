import { authHandlers } from "@/server/auth/routes";

export const runtime = "nodejs";

export async function GET(request: Request) {
  return authHandlers.guardian(request);
}
