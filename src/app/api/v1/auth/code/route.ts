import { authHandlers } from "@/server/auth/routes";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return authHandlers.requestCode(request);
}
