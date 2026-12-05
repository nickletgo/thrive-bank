import { and, asc, count, eq, gt, lte } from "drizzle-orm";

import type { createAuth } from "@/server/auth/auth";
import type { database } from "@/server/db";
import { household, productEvent } from "@/server/db/schema";
import {
  productEventSummaryResponseSchema,
  type ProductEventSummaryResponse,
} from "./contract";

export const PRODUCT_EVENT_RETENTION_DAYS = 90;
const retentionMilliseconds = PRODUCT_EVENT_RETENTION_DAYS * 24 * 60 * 60 * 1_000;

export function productEventCutoff(now: Date) {
  return new Date(now.getTime() - retentionMilliseconds);
}

export function createProductEventHandlers(
  db: typeof database.db,
  auth: ReturnType<typeof createAuth>,
  clock: () => Date = () => new Date(),
) {
  return {
    async summary(request: Request, householdId: string) {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) {
        return Response.json(
          { error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } },
          { status: 401 },
        );
      }
      return db.transaction(async (tx) => {
        const [owned] = await tx.select({ id: household.id }).from(household).where(and(
          eq(household.id, householdId), eq(household.ownerGuardianId, session.user.id),
        )).limit(1);
        if (!owned) {
          return Response.json(
            { error: { code: "HOUSEHOLD_NOT_FOUND", message: "That Household is not available." } },
            { status: 404 },
          );
        }
        const until = clock();
        const since = productEventCutoff(until);
        const events = await tx.select({
          type: productEvent.type, outcome: productEvent.outcome, count: count(),
        }).from(productEvent).where(and(
          eq(productEvent.householdId, householdId),
          gt(productEvent.occurredAt, since),
          lte(productEvent.occurredAt, until),
        )).groupBy(productEvent.type, productEvent.outcome).orderBy(asc(productEvent.type));
        return Response.json({
          data: {
            retentionDays: PRODUCT_EVENT_RETENTION_DAYS,
            since: since.toISOString(), until: until.toISOString(),
            events: productEventSummaryResponseSchema.shape.data.shape.events.parse(events),
          },
        } satisfies ProductEventSummaryResponse, { headers: { "cache-control": "private, no-store" } });
      }, { isolationLevel: "repeatable read", accessMode: "read only" });
    },
  };
}
