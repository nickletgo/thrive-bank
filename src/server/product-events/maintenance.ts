import { timingSafeEqual } from "node:crypto";

import { sql } from "drizzle-orm";

import type { database } from "@/server/db";
import { productEvent } from "@/server/db/schema";
import type { ProductEventMaintenanceResponse } from "./contract";
import { PRODUCT_EVENT_RETENTION_DAYS, productEventCutoff } from "./http";

export function createProductEventMaintenanceHandler(
  db: typeof database.db,
  options: { secret?: string; clock?: () => Date } = {},
) {
  return async function maintain(request: Request) {
    const expected = options.secret;
    const supplied = request.headers.get("authorization");
    if (!expected || expected.length < 32 || !supplied || !matches(supplied, `Bearer ${expected}`)) {
      return Response.json(
        { error: { code: "MAINTENANCE_UNAUTHORIZED", message: "Operator authorization is required." } },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }
    const cutoff = productEventCutoff((options.clock ?? (() => new Date()))());
    const result = await db.execute<{ deleted: number }>(sql`
      with expired as (
        delete from ${productEvent}
        where ${productEvent.occurredAt} <= ${cutoff.toISOString()}::timestamp
        returning 1
      )
      select count(*)::integer as deleted from expired
    `);
    return Response.json(
      { data: { deleted: result.rows[0].deleted, retentionDays: PRODUCT_EVENT_RETENTION_DAYS } } satisfies ProductEventMaintenanceResponse,
      { headers: { "cache-control": "no-store" } },
    );
  };
}

function matches(supplied: string, expected: string) {
  const actual = Buffer.from(supplied);
  const wanted = Buffer.from(expected);
  return actual.length === wanted.length && timingSafeEqual(actual, wanted);
}
