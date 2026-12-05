import type { createAuth } from "@/server/auth/auth";
import type { database } from "@/server/db";
import type { DatabaseTransaction } from "@/server/db/transaction";
import {
  cancelRedemptionBody,
  createRedemptionBody,
  fulfillRedemptionBody,
} from "./contract";
import {
  cancelRedemption,
  createRedemption,
  fulfillRedemption,
  listRedemptions,
  type CreateRedemptionError,
  type ResolveRedemptionError,
} from "./repository";

type Auth = ReturnType<typeof createAuth>;
type Database = typeof database.db;
type TransactionContext = {
  guardianId: string;
  transaction: DatabaseTransaction;
};

export function createRedemptionHandlers(
  db: Database,
  auth: Auth,
  clock: () => Date = () => new Date(),
) {
  async function guardianId(
    request: Request,
    context?: TransactionContext,
  ) {
    return (
      context?.guardianId ??
      (await auth.api.getSession({ headers: request.headers }))?.user.id
    );
  }

  return {
    async list(request: Request, householdId: string) {
      const ownerGuardianId = await guardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const url = new URL(request.url);
      const status = url.searchParams.get("status");
      const childProfileId = url.searchParams.get("childProfileId");
      const redemptions = await listRedemptions(db, householdId, ownerGuardianId, {
        status: isRedemptionStatus(status) ? status : undefined,
        childProfileId: childProfileId ?? undefined,
      });
      return redemptions
        ? Response.json({ data: { redemptions } })
        : householdNotFound();
    },

    async create(
      request: Request,
      householdId: string,
      context?: TransactionContext,
    ) {
      const ownerGuardianId = await guardianId(request, context);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const rawBody = await readJson(request);
      const body = rawBody.ok
        ? createRedemptionBody.safeParse(rawBody.value)
        : undefined;
      if (!body?.success) {
        return invalidRedemption();
      }
      const outcome = await createRedemption(
        db,
        householdId,
        ownerGuardianId,
        body.data,
        clock(),
        context?.transaction,
      );
      return outcome.ok
        ? Response.json(outcome.result, {
            status: outcome.replayed ? 200 : 201,
          })
        : createRedemptionError(outcome.error);
    },

    async fulfill(
      request: Request,
      householdId: string,
      redemptionId: string,
      context?: TransactionContext,
    ) {
      const ownerGuardianId = await guardianId(request, context);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const rawBody = await readJson(request);
      const body = rawBody.ok
        ? fulfillRedemptionBody.safeParse(rawBody.value)
        : undefined;
      if (!body?.success) {
        return invalidFulfillment();
      }
      const outcome = await fulfillRedemption(
        db,
        householdId,
        ownerGuardianId,
        redemptionId,
        body.data,
        clock(),
        context?.transaction,
      );
      return outcome.ok
        ? Response.json(outcome.result)
        : resolveRedemptionError(outcome.error);
    },

    async cancel(
      request: Request,
      householdId: string,
      redemptionId: string,
      context?: TransactionContext,
    ) {
      const ownerGuardianId = await guardianId(request, context);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const rawBody = await readJson(request);
      const body = rawBody.ok
        ? cancelRedemptionBody.safeParse(rawBody.value)
        : undefined;
      if (!body?.success) {
        return invalidCancellation();
      }
      const outcome = await cancelRedemption(
        db,
        householdId,
        ownerGuardianId,
        redemptionId,
        body.data,
        clock(),
        context?.transaction,
      );
      return outcome.ok
        ? Response.json(outcome.result)
        : resolveRedemptionError(outcome.error);
    },
  };
}

function isRedemptionStatus(
  value: string | null,
): value is "PENDING" | "FULFILLED" | "CANCELLED" {
  return value === "PENDING" || value === "FULFILLED" || value === "CANCELLED";
}

function authRequired() {
  return Response.json(
    { error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } },
    { status: 401 },
  );
}

function householdNotFound() {
  return Response.json(
    {
      error: {
        code: "HOUSEHOLD_NOT_FOUND",
        message: "That Household is not available.",
      },
    },
    { status: 404 },
  );
}

function invalidRedemption() {
  return Response.json(
    {
      error: {
        code: "REDEMPTION_INVALID",
        message: "Choose a Child Profile and an active Catalog Reward.",
      },
    },
    { status: 400 },
  );
}

function invalidFulfillment() {
  return Response.json(
    {
      error: {
        code: "REDEMPTION_FULFILLMENT_INVALID",
        message: "Enter a short note or leave it blank.",
      },
    },
    { status: 400 },
  );
}

function invalidCancellation() {
  return Response.json(
    {
      error: {
        code: "REDEMPTION_CANCELLATION_INVALID",
        message: "Enter a reason for the Redemption Cancellation.",
      },
    },
    { status: 400 },
  );
}

function createRedemptionError(code: CreateRedemptionError) {
  const details = {
    CHILD_PROFILE_NOT_FOUND: {
      status: 404,
      message: "That Child Profile is not available.",
    },
    CATALOG_REWARD_NOT_FOUND: {
      status: 409,
      message: "That Catalog Reward is not available.",
    },
    CATALOG_REWARD_REMOVED: {
      status: 409,
      message: "That Catalog Reward has been removed.",
    },
    CATALOG_REWARD_SUSPENDED: {
      status: 409,
      message: "That Catalog Reward is suspended.",
    },
    CATALOG_REWARD_NOT_YET_ACTIVE: {
      status: 409,
      message: "That Catalog Reward is not active yet.",
    },
    INSUFFICIENT_AVAILABLE_STARS: {
      status: 409,
      message: "This Child Profile does not have enough Available Stars.",
    },
    COMMAND_ID_CONFLICT: {
      status: 409,
      message: "Use a new Command ID for a different action.",
    },
  } as const;
  const detail = details[code];
  return Response.json(
    { error: { code, message: detail.message } },
    { status: detail.status },
  );
}

function resolveRedemptionError(code: ResolveRedemptionError) {
  const details = {
    CHILD_PROFILE_NOT_FOUND: {
      status: 404,
      message: "That Child Profile is not available.",
    },
    HOUSEHOLD_NOT_FOUND: {
      status: 404,
      message: "That Household is not available.",
    },
    REDEMPTION_NOT_FOUND: {
      status: 404,
      message: "That Redemption is not available.",
    },
    REDEMPTION_NOT_PENDING: {
      status: 409,
      message: "That Redemption is no longer pending.",
    },
    COMMAND_ID_CONFLICT: {
      status: 409,
      message: "Use a new Command ID for a different action.",
    },
  } as const;
  const detail = details[code];
  return Response.json(
    { error: { code, message: detail.message } },
    { status: detail.status },
  );
}

async function readJson(
  request: Request,
): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: await request.json() };
  } catch (error) {
    if (error instanceof SyntaxError) {
      return { ok: false };
    }
    throw error;
  }
}
