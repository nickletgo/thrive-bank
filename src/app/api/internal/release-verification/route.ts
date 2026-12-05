import { createHash, timingSafeEqual } from "node:crypto";
import { connectionIdentity, targetDigest, verification } from "@/contracts/release-verification.mjs";
import { database } from "@/server/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const headers = { "cache-control": "private, no-store" };
const hash = (value: string) => createHash("sha256").update(value).digest();

export async function GET(request: Request) {
  const secret = process.env.RELEASE_PROBE_SECRET;
  if (!secret || secret.length < 32 || !process.env.DATABASE_URL || !process.env.BETTER_AUTH_URL ||
    !timingSafeEqual(hash(request.headers.get("authorization") ?? ""), hash(`Bearer ${secret}`))) {
    return new Response(null, { status: 404, headers });
  }
  try {
    const identity = connectionIdentity(process.env.DATABASE_URL, true);
    const pool = database.db.$client;
    const { rows: [actual] } = await pool.query(
      "select current_database() as db, current_user as role");
    if (identity.database !== actual.db || identity.role !== actual.role) throw new Error("identity mismatch");
    const migrations = (await pool.query(
      'select hash, created_at::float8 as "createdAt" from drizzle.__drizzle_migrations order by id limit 513')).rows;
    return Response.json(verification.parse({ schemaVersion: 2, deploymentId: process.env.VERCEL_DEPLOYMENT_ID, targetDigest: targetDigest(identity),
      authOrigin: process.env.BETTER_AUTH_URL, migrations }), { headers });
  } catch {
    return new Response(null, { status: 503, headers });
  }
}
