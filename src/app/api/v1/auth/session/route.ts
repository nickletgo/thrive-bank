import { authHandlers } from "@/server/auth/routes";

export const runtime = "nodejs";

export async function POST(request: Request) {
  return authHandlers.signIn(request);
}

export async function DELETE(request: Request) {
  return authHandlers.signOut(request);
}
