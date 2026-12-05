import type { createAuth } from "@/server/auth/auth";
import type { database } from "@/server/db";
import type { DatabaseTransaction } from "@/server/db/transaction";
import { completeBankDayBody } from "./contract";
import {
  completeBankDay,
  readBankDay,
  type BankDayError,
} from "./repository";

type Auth = ReturnType<typeof createAuth>;
type Database = typeof database.db;
type TransactionContext = {
  guardianId: string;
  transaction: DatabaseTransaction;
};

export function createBankDayHandlers(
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
    async read(request: Request, householdId: string, childProfileId: string) {
      const ownerGuardianId = await guardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const bankDay = await readBankDay(
        db,
        householdId,
        ownerGuardianId,
        childProfileId,
        clock(),
      );
      return bankDay
        ? Response.json({ data: { bankDay } })
        : bankDayError("CHILD_PROFILE_NOT_FOUND");
    },

    async complete(
      request: Request,
      householdId: string,
      childProfileId: string,
      context?: TransactionContext,
    ) {
      const ownerGuardianId = await guardianId(request, context);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const body = await parseBody(request);
      if (!body.success) {
        return invalidBankDay();
      }
      const outcome = await completeBankDay(
        db,
        householdId,
        ownerGuardianId,
        childProfileId,
        body.data,
        clock(),
        context?.transaction,
      );
      return outcome.ok
        ? Response.json(outcome.result, {
            status: outcome.replayed ? 200 : 201,
          })
        : bankDayError(outcome.error);
    },
  };
}

async function parseBody(request: Request) {
  try {
    return completeBankDayBody.safeParse(await request.json());
  } catch (error) {
    if (error instanceof SyntaxError) {
      return completeBankDayBody.safeParse(undefined);
    }
    throw error;
  }
}

function authRequired() {
  return Response.json(
    { error: { code: "AUTH_REQUIRED", message: "Sign in to continue." } },
    { status: 401 },
  );
}

function invalidBankDay() {
  return Response.json(
    {
      error: {
        code: "BANK_DAY_INVALID",
        message: "Review every Bank Day section and record one child choice.",
      },
    },
    { status: 400 },
  );
}

function bankDayError(code: BankDayError) {
  const details = {
    CHILD_PROFILE_NOT_FOUND: [404, "That Child Profile is not available."],
    BANK_DAY_NOT_DUE: [409, "Bank Day is not due for this Child Profile."],
    BANK_DAY_REDEMPTION_NOT_FOUND: [
      409,
      "Choose a Redemption for this Child Profile.",
    ],
    COMMAND_ID_CONFLICT: [409, "Use a new Command ID for a different action."],
  } as const;
  const [status, message] = details[code];
  return Response.json({ error: { code, message } }, { status });
}
