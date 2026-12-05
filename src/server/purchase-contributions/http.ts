import type { createAuth } from "@/server/auth/auth";
import type { database } from "@/server/db";
import type { DatabaseTransaction } from "@/server/db/transaction";
import { createPurchaseContributionBody } from "./contract";
import {
  createPurchaseContribution,
  type PurchaseContributionError,
} from "./repository";

type Auth = ReturnType<typeof createAuth>;
type Database = typeof database.db;
type TransactionContext = {
  guardianId: string;
  transaction: DatabaseTransaction;
};

export function createPurchaseContributionHandlers(
  db: Database,
  auth: Auth,
  clock: () => Date = () => new Date(),
) {
  return {
    async create(
      request: Request,
      householdId: string,
      context?: TransactionContext,
    ) {
      const guardianId =
        context?.guardianId ??
        (await auth.api.getSession({ headers: request.headers }))?.user.id;
      if (!guardianId) {
        return Response.json(
          { error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } },
          { status: 401 },
        );
      }

      let value: unknown;
      try {
        value = await request.json();
      } catch (error) {
        if (!(error instanceof SyntaxError)) {
          throw error;
        }
      }
      const body = createPurchaseContributionBody.safeParse(value);
      if (!body.success) {
        return Response.json(
          {
            error: {
              code: "PURCHASE_CONTRIBUTION_INVALID",
              message:
                "Enter an item, a positive item price, and a positive whole-Star amount.",
            },
          },
          { status: 400 },
        );
      }

      const outcome = await createPurchaseContribution(
        db,
        householdId,
        guardianId,
        body.data,
        clock(),
        context?.transaction,
      );
      return outcome.ok
        ? Response.json(outcome.result, {
            status: outcome.replayed ? 200 : 201,
          })
        : purchaseContributionError(outcome.error);
    },
  };
}

function purchaseContributionError(code: PurchaseContributionError) {
  const details = {
    CHILD_PROFILE_NOT_FOUND: {
      status: 404,
      message: "That Child Profile is not available.",
    },
    INSUFFICIENT_AVAILABLE_STARS: {
      status: 409,
      message: "This Child Profile does not have enough Available Stars.",
    },
    PURCHASE_CONTRIBUTION_EXCEEDS_ITEM_PRICE: {
      status: 409,
      message:
        "The Purchase Contribution cannot exceed the item price because Thrive Bank does not create cash change.",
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
