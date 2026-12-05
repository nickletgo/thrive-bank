import type { createAuth } from "@/server/auth/auth";
import type { database } from "@/server/db";
import type { DatabaseTransaction } from "@/server/db/transaction";
import {
  createCatalogRewardBody,
  updateCatalogRewardBody,
} from "./contract";
import {
  createCatalogReward,
  listCatalogRewards,
  updateCatalogReward,
  type CatalogError,
} from "./repository";

type Auth = ReturnType<typeof createAuth>;
type Database = typeof database.db;
type TransactionContext = {
  guardianId: string;
  transaction: DatabaseTransaction;
};

export function createCatalogHandlers(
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
      const rewards = await listCatalogRewards(
        db,
        householdId,
        ownerGuardianId,
        clock(),
      );
      return rewards
        ? Response.json({ data: { catalogRewards: rewards } })
        : catalogError("HOUSEHOLD_NOT_FOUND");
    },

    async create(request: Request, householdId: string) {
      const ownerGuardianId = await guardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const rawBody = await readJson(request);
      const body = rawBody.ok
        ? createCatalogRewardBody.safeParse(rawBody.value)
        : undefined;
      if (!body?.success) {
        return invalidCatalogReward();
      }
      const outcome = await createCatalogReward(
        db,
        householdId,
        ownerGuardianId,
        body.data,
        clock(),
      );
      return outcome.ok
        ? Response.json(outcome.result, {
            status: outcome.replayed ? 200 : 201,
          })
        : catalogError(outcome.error);
    },

    async update(
      request: Request,
      householdId: string,
      rewardId: string,
      context?: TransactionContext,
    ) {
      const ownerGuardianId = await guardianId(request, context);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const rawBody = await readJson(request);
      const body = rawBody.ok
        ? updateCatalogRewardBody.safeParse(rawBody.value)
        : undefined;
      if (!body?.success) {
        return invalidCatalogReward();
      }
      const outcome = await updateCatalogReward(
        db,
        householdId,
        rewardId,
        ownerGuardianId,
        body.data,
        clock(),
        context?.transaction,
      );
      return outcome.ok
        ? Response.json(outcome.result)
        : catalogError(outcome.error);
    },
  };
}

function authRequired() {
  return Response.json(
    { error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } },
    { status: 401 },
  );
}

function invalidCatalogReward() {
  return Response.json(
    {
      error: {
        code: "CATALOG_REWARD_INVALID",
        message: "Enter a reward name and a positive whole-star price.",
      },
    },
    { status: 400 },
  );
}

function catalogError(code: CatalogError) {
  const details = {
    HOUSEHOLD_NOT_FOUND: {
      status: 404,
      message: "That Household is not available.",
    },
    CATALOG_REWARD_NOT_FOUND: {
      status: 404,
      message: "That Catalog Reward is not available.",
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
