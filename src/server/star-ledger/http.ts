import { and, asc, eq, gt, inArray } from "drizzle-orm";

import type { createAuth } from "@/server/auth/auth";
import type { database } from "@/server/db";
import type { DatabaseTransaction } from "@/server/db/transaction";
import { offlineCommandOutcome } from "@/server/db/schema";
import {
  decodeHouseholdCursor,
  encodeHouseholdCursor,
} from "@/server/sync/cursor";
import {
  createCorrectionBody,
  createErrorAcknowledgmentBody,
  createStarAwardBody,
  HOUSEHOLD_CHANGE_PAGE_SIZE,
} from "./contract";
import {
  createCorrection,
  createErrorAcknowledgment,
  createStarAward,
  readChildLedger,
  readHouseholdChanges,
  readLedgerChangeDetails,
  type CorrectionError,
  type ErrorAcknowledgmentError,
} from "./repository";

type Auth = ReturnType<typeof createAuth>;
type Database = typeof database.db;
type TransactionContext = {
  guardianId: string;
  transaction: DatabaseTransaction;
};

export function createStarLedgerHandlers(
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
    async award(
      request: Request,
      householdId: string,
      context?: TransactionContext,
    ) {
      const ownerGuardianId = await guardianId(request, context);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const rawBody = await readJson(request);
      if (!rawBody.ok) {
        return invalidAward();
      }
      const body = createStarAwardBody.safeParse(rawBody.value);
      if (!body.success) {
        return invalidAward();
      }

      const outcome = await createStarAward(
        db,
        householdId,
        ownerGuardianId,
        body.data,
        clock(),
        context?.transaction,
      );
      if (!outcome.ok) {
        return awardError(outcome.error);
      }
      return Response.json(outcome.result, {
        status: outcome.replayed ? 200 : 201,
      });
    },

    async ledger(
      request: Request,
      householdId: string,
      childProfileId: string,
    ) {
      const ownerGuardianId = await guardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const result = await db.transaction(
        (tx) => readChildLedger(tx, householdId, ownerGuardianId, childProfileId),
        { isolationLevel: "repeatable read", accessMode: "read only" },
      );
      return result
        ? Response.json({ data: result })
        : childProfileNotFound();
    },

    async correct(
      request: Request,
      householdId: string,
      ledgerEntryId: string,
      context?: TransactionContext,
    ) {
      const ownerGuardianId = await guardianId(request, context);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const rawBody = await readJson(request);
      const body = rawBody.ok
        ? createCorrectionBody.safeParse(rawBody.value)
        : undefined;
      if (!body?.success) {
        return invalidCorrection();
      }

      const outcome = await createCorrection(
        db,
        householdId,
        ownerGuardianId,
        ledgerEntryId,
        body.data,
        clock(),
        context?.transaction,
      );
      if (!outcome.ok) {
        return correctionError(outcome.error);
      }
      return Response.json(outcome.result, {
        status: outcome.replayed ? 200 : 201,
      });
    },

    async acknowledgeError(
      request: Request,
      householdId: string,
      ledgerEntryId: string,
      context?: TransactionContext,
    ) {
      const ownerGuardianId = await guardianId(request, context);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const rawBody = await readJson(request);
      const body = rawBody.ok
        ? createErrorAcknowledgmentBody.safeParse(rawBody.value)
        : undefined;
      if (!body?.success) {
        return invalidErrorAcknowledgment();
      }

      const outcome = await createErrorAcknowledgment(
        db,
        householdId,
        ownerGuardianId,
        ledgerEntryId,
        body.data,
        clock(),
        context?.transaction,
      );
      if (!outcome.ok) {
        return errorAcknowledgmentError(outcome.error);
      }
      return Response.json(outcome.result, {
        status: outcome.replayed ? 200 : 201,
      });
    },

    async changes(request: Request, householdId: string) {
      const ownerGuardianId = await guardianId(request);
      if (!ownerGuardianId) {
        return authRequired();
      }
      const cursor = new URL(request.url).searchParams.get("cursor");
      const cursorState = decodeHouseholdCursor(cursor);
      if (cursorState === undefined) {
        return Response.json(
          {
            error: {
              code: "SYNC_CURSOR_INVALID",
              message: "Refresh Household changes from the beginning.",
            },
          },
          { status: 400 },
        );
      }
      return db.transaction(async (tx) => {
        const availableEntries = await readHouseholdChanges(
          tx,
          householdId,
          ownerGuardianId,
          cursorState.ledger,
        );
        if (!availableEntries) {
          return householdNotFound();
        }
        const entries = availableEntries.slice(0, HOUSEHOLD_CHANGE_PAGE_SIZE);
        const availableCommands = await tx
          .select()
          .from(offlineCommandOutcome)
          .where(
            and(
              eq(offlineCommandOutcome.householdId, householdId),
              eq(offlineCommandOutcome.guardianId, ownerGuardianId),
              eq(offlineCommandOutcome.status, "ACCEPTED"),
              gt(offlineCommandOutcome.changeSequence, cursorState.commands),
            ),
          )
          .orderBy(asc(offlineCommandOutcome.changeSequence))
          .limit(HOUSEHOLD_CHANGE_PAGE_SIZE + 1);
        const commandChanges = availableCommands.slice(0, HOUSEHOLD_CHANGE_PAGE_SIZE);
        const unifiedLedgerCommandIds =
          entries.length === 0
            ? []
            : await tx
              .select({ commandId: offlineCommandOutcome.commandId })
              .from(offlineCommandOutcome)
              .where(
                and(
                  eq(offlineCommandOutcome.householdId, householdId),
                  eq(offlineCommandOutcome.status, "ACCEPTED"),
                  inArray(
                    offlineCommandOutcome.commandId,
                    entries.map((entry) => entry.commandId),
                  ),
                ),
              );
        const unifiedIds = new Set(
          unifiedLedgerCommandIds.map((command) => command.commandId),
        );
        const latestLedger =
          entries.at(-1)?.changeSequence ?? cursorState.ledger;
        const latestCommand =
          commandChanges.at(-1)?.changeSequence ?? cursorState.commands;
        const changes = [
          ...entries
            .filter((entry) => !unifiedIds.has(entry.commandId))
            .map((entry) => ({
              id: entry.id,
              type: "LEDGER_ENTRY_ACCEPTED" as const,
              childProfileId: entry.childProfileId,
              availableStars: entry.availableStarsAfter,
              acceptedAt: entry.acceptedAt.toISOString(),
            })),
          ...commandChanges.map((command) => ({
            id: command.commandId,
            type: "COMMAND_ACCEPTED" as const,
            commandType: command.type,
            result: command.result,
            acceptedAt: command.createdAt.toISOString(),
          })),
        ].sort((left, right) => left.acceptedAt.localeCompare(right.acceptedAt));
        return Response.json({
          data: {
            changes,
            ...await readLedgerChangeDetails(tx, householdId, entries),
            hasMore: availableEntries.length > HOUSEHOLD_CHANGE_PAGE_SIZE ||
              availableCommands.length > HOUSEHOLD_CHANGE_PAGE_SIZE,
            cursor: encodeHouseholdCursor({
              ledger: latestLedger,
              commands: latestCommand,
            }),
          },
        });
      }, { isolationLevel: "repeatable read", accessMode: "read only" });
    },
  };
}

function invalidAward() {
  return Response.json(
    {
      error: {
        code: "STAR_AWARD_INVALID",
        message: "Enter a positive whole-star amount and a short note.",
      },
    },
    { status: 400 },
  );
}

function awardError(
  code:
    | "CHILD_PROFILE_NOT_FOUND"
    | "AWARD_THRESHOLD_ACKNOWLEDGMENT_REQUIRED"
    | "COMMAND_ID_CONFLICT",
) {
  const errors = {
    CHILD_PROFILE_NOT_FOUND: {
      status: 404,
      message: "That Child Profile is not available.",
    },
    AWARD_THRESHOLD_ACKNOWLEDGMENT_REQUIRED: {
      status: 409,
      message: "Review and confirm this exact large Star Award.",
    },
    COMMAND_ID_CONFLICT: {
      status: 409,
      message: "Use a new Command ID for a different action.",
    },
  } as const;
  const error = errors[code];
  return Response.json(
    { error: { code, message: error.message } },
    { status: error.status },
  );
}

function invalidCorrection() {
  return Response.json(
    {
      error: {
        code: "CORRECTION_INVALID",
        message: "Enter a reason for this Correction.",
      },
    },
    { status: 400 },
  );
}

function invalidErrorAcknowledgment() {
  return Response.json(
    {
      error: {
        code: "ERROR_ACKNOWLEDGMENT_INVALID",
        message: "Enter a reason for this Error Acknowledgment.",
      },
    },
    { status: 400 },
  );
}

function correctionError(code: CorrectionError) {
  const errors = {
    HOUSEHOLD_NOT_FOUND: {
      status: 404,
      message: "That Household is not available.",
    },
    LEDGER_ENTRY_NOT_FOUND: {
      status: 404,
      message: "That Ledger Entry is not available.",
    },
    CHILD_PROFILE_NOT_FOUND: {
      status: 404,
      message: "That Child Profile is not available.",
    },
    LEDGER_ENTRY_TYPE_INELIGIBLE: {
      status: 409,
      message: "That Ledger Entry type cannot be corrected.",
    },
    LEDGER_ENTRY_ALREADY_REVERSED: {
      status: 409,
      message:
        "That Ledger Entry has already been corrected or acknowledged.",
    },
    CORRECTION_VALUE_ALREADY_CONSUMED: {
      status: 409,
      message:
        "Those Stars were already fulfilled or spent and cannot be reversed without creating debt. Record an Error Acknowledgment instead.",
    },
    COMMAND_ID_CONFLICT: {
      status: 409,
      message: "Use a new Command ID for a different action.",
    },
  } as const;
  const error = errors[code];
  return Response.json(
    { error: { code, message: error.message } },
    { status: error.status },
  );
}

function errorAcknowledgmentError(code: ErrorAcknowledgmentError) {
  const errors = {
    HOUSEHOLD_NOT_FOUND: {
      status: 404,
      message: "That Household is not available.",
    },
    LEDGER_ENTRY_NOT_FOUND: {
      status: 404,
      message: "That Ledger Entry is not available.",
    },
    CHILD_PROFILE_NOT_FOUND: {
      status: 404,
      message: "That Child Profile is not available.",
    },
    LEDGER_ENTRY_TYPE_INELIGIBLE: {
      status: 409,
      message: "That Ledger Entry type cannot be acknowledged.",
    },
    LEDGER_ENTRY_ALREADY_REVERSED: {
      status: 409,
      message:
        "That Ledger Entry has already been corrected or acknowledged.",
    },
    LEDGER_ENTRY_STILL_REVERSIBLE: {
      status: 409,
      message:
        "That Ledger Entry can still be safely corrected. Use Correction instead of an Error Acknowledgment.",
    },
    COMMAND_ID_CONFLICT: {
      status: 409,
      message: "Use a new Command ID for a different action.",
    },
  } as const;
  const error = errors[code];
  return Response.json(
    { error: { code, message: error.message } },
    { status: error.status },
  );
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

function childProfileNotFound() {
  return Response.json(
    {
      error: {
        code: "CHILD_PROFILE_NOT_FOUND",
        message: "That Child Profile is not available.",
      },
    },
    { status: 404 },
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
