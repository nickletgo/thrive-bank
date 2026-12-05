import { createHash } from "node:crypto";

import { and, eq, inArray, sql } from "drizzle-orm";

import type { createAuth } from "@/server/auth/auth";
import { createBankDayHandlers } from "@/server/bank-days/http";
import { createCatalogHandlers } from "@/server/catalog/http";
import { toCatalogRewardView } from "@/server/catalog/repository";
import { normalizeDisplayName } from "@/server/child-profiles/contract";
import { listChildProfiles } from "@/server/child-profiles/repository";
import type { database } from "@/server/db";
import {
  childProfile,
  catalogReward,
  household,
  householdDeletionReceipt,
  offlineCommandOutcome,
  redemption,
} from "@/server/db/schema";
import { createPurchaseContributionHandlers } from "@/server/purchase-contributions/http";
import { createRedemptionHandlers } from "@/server/redemptions/http";
import { createStarLedgerHandlers } from "@/server/star-ledger/http";
import { lockOwnedHousehold } from "@/server/households/locking";
import { encodeHouseholdCursor } from "@/server/sync/cursor";
import { nextCommandChangeSequence } from "@/server/sync/sequence";
import {
  type OfflineCommand,
  processOfflineCommandsBody,
} from "./contract";

type Auth = ReturnType<typeof createAuth>;
type Database = typeof database.db;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

type AcceptedOutcome = {
  commandId: string;
  status: "ACCEPTED";
  result: unknown;
};

type RejectedOutcome = {
  commandId: string;
  status: "REJECTED";
  error: { code: string; message: string };
};

type CommandOutcome = AcceptedOutcome | RejectedOutcome;
type ProcessedCommand =
  | { outcome: CommandOutcome }
  | { transient: Response };

export function createOfflineCommandHandlers(db: Database, auth: Auth) {
  const redemptions = createRedemptionHandlers(db, auth);
  const starLedger = createStarLedgerHandlers(db, auth);
  const catalog = createCatalogHandlers(db, auth);
  const purchaseContributions = createPurchaseContributionHandlers(db, auth);
  const bankDays = createBankDayHandlers(db, auth);

  return {
    async process(request: Request, householdId: string) {
      const session = await auth.api.getSession({ headers: request.headers });
      if (!session) {
        return authRequired();
      }

      const [ownedHousehold] = await db
        .select({ id: household.id })
        .from(household)
        .where(
          and(
            eq(household.id, householdId),
            eq(household.ownerGuardianId, session.user.id),
          ),
        )
        .limit(1);
      const body = await parseBody(request);
      if (!ownedHousehold) {
        if (body.success && body.data.commands.length === 1) {
          const receipt = await replayDeletion(db, householdId, session.user.id, body.data.commands[0]);
          if (receipt) return commandResponse([receipt]);
        }
        return householdNotFound();
      }
      if (!body.success) {
        return invalidCommands();
      }
      const orderedCommands = orderCommands(body.data.commands);
      if (!orderedCommands) {
        return invalidCausalChain();
      }

      const outcomes: CommandOutcome[] = [];
      let deleted = false;
      for (const command of orderedCommands) {
        if (deleted) {
          outcomes.push(rejected(command.commandId, "HOUSEHOLD_NOT_FOUND", "That Household is not available."));
          continue;
        }
        const processed = await db.transaction(
          async (tx): Promise<ProcessedCommand> => {
          if (!(await lockOwnedHousehold(tx, householdId, session.user.id))) {
            const receipt = await replayDeletion(tx, householdId, session.user.id, command);
            if (receipt) return { outcome: receipt };
            return { transient: householdNotFound() };
          }
          await tx.execute(
            sql`select pg_advisory_xact_lock(hashtextextended(${"offline-command:" + command.commandId}, 0))`,
          );
          const [deletedCommand] = await tx.select({ commandId: householdDeletionReceipt.commandId })
            .from(householdDeletionReceipt)
            .where(eq(householdDeletionReceipt.commandId, command.commandId))
            .limit(1);
          if (deletedCommand) {
            return { outcome: rejected(
              command.commandId, "COMMAND_ID_CONFLICT",
              "Use a new Command ID for a different action.",
            ) };
          }
          const signature = JSON.stringify(command);
          const [stored] = await tx
            .select()
            .from(offlineCommandOutcome)
            .where(eq(offlineCommandOutcome.commandId, command.commandId))
            .limit(1);

          if (stored) {
            if (
              stored.householdId !== householdId ||
              stored.guardianId !== session.user.id ||
              stored.requestSignature !== signature
            ) {
              return {
                outcome: rejected(
                  command.commandId,
                  "COMMAND_ID_CONFLICT",
                  "Use a new Command ID for a different action.",
                ),
              };
            }
            return { outcome: storedOutcome(stored) };
          }

          const causalError = await validatePredecessors(
            tx,
            command,
            householdId,
            session.user.id,
          );
          if (causalError) {
            await saveOutcome(
              tx,
              command,
              householdId,
              session.user.id,
              signature,
              causalError,
              409,
            );
            return { outcome: causalError };
          }

          const response = await dispatch(
            command,
            request.headers,
            householdId,
            session.user.id,
            tx,
            catalog,
            purchaseContributions,
            bankDays,
            starLedger,
            redemptions,
          );
          const result: unknown = await response.json();
          if (response.status === 429 || response.status >= 500) {
            return {
              transient: Response.json(result, { status: response.status }),
            };
          }

          const outcome: CommandOutcome = response.ok
            ? {
                commandId: command.commandId,
                status: "ACCEPTED",
                result,
              }
            : {
                commandId: command.commandId,
                status: "REJECTED",
                error: toCommandError(result),
              };
          if (command.type !== "HOUSEHOLD_DELETE" || !response.ok) {
            await saveOutcome(
              tx,
              command,
              householdId,
              session.user.id,
              signature,
              outcome,
              response.status,
            );
          }
          return { outcome };
          },
        );

        if ("transient" in processed) {
          return processed.transient;
        }
        outcomes.push(processed.outcome);
        deleted = command.type === "HOUSEHOLD_DELETE" && processed.outcome.status === "ACCEPTED";
      }
      if (deleted) return commandResponse(outcomes);

      const [latest] = await db
        .select({
          ledger: household.ledgerChangeSequence,
          commands: household.commandChangeSequence,
        })
        .from(household)
        .where(eq(household.id, householdId))
        .limit(1);

      if (!latest) return householdNotFound();
      return Response.json({
        data: {
          outcomes,
          cursor: encodeHouseholdCursor({
            ledger: latest?.ledger ?? 0,
            commands: latest?.commands ?? 0,
          }),
        },
      });
    },
  };
}

function orderCommands(commands: OfflineCommand[]) {
  const batchIds = new Set(commands.map((command) => command.commandId));
  const processed = new Set<string>();
  const pending = [...commands];
  const ordered: OfflineCommand[] = [];

  while (pending.length > 0) {
    const readyIndex = pending.findIndex((command) =>
      command.causalPredecessorIds.every(
        (predecessorId) =>
          !batchIds.has(predecessorId) || processed.has(predecessorId),
      ),
    );
    if (readyIndex === -1) {
      return undefined;
    }
    const [ready] = pending.splice(readyIndex, 1);
    if (!ready) {
      return undefined;
    }
    ordered.push(ready);
    processed.add(ready.commandId);
  }

  return ordered;
}

async function validatePredecessors(
  tx: Transaction,
  command: OfflineCommand,
  householdId: string,
  guardianId: string,
) {
  if (command.causalPredecessorIds.length === 0) {
    return undefined;
  }
  const predecessors = await tx
    .select({
      commandId: offlineCommandOutcome.commandId,
      status: offlineCommandOutcome.status,
    })
    .from(offlineCommandOutcome)
    .where(
      and(
        inArray(
          offlineCommandOutcome.commandId,
          command.causalPredecessorIds,
        ),
        eq(offlineCommandOutcome.householdId, householdId),
        eq(offlineCommandOutcome.guardianId, guardianId),
      ),
    );
  const found = new Map(
    predecessors.map((predecessor) => [
      predecessor.commandId,
      predecessor.status,
    ]),
  );
  const unavailable = command.causalPredecessorIds.find(
    (predecessorId) => !found.has(predecessorId),
  );
  if (unavailable) {
    return rejected(
      command.commandId,
      "CAUSAL_PREDECESSOR_NOT_FOUND",
      "This Tentative Action depends on an action that is not available.",
    );
  }
  const failed = command.causalPredecessorIds.find(
    (predecessorId) => found.get(predecessorId) !== "ACCEPTED",
  );
  if (failed) {
    return rejected(
      command.commandId,
      "CAUSAL_PREDECESSOR_REJECTED",
      "This Tentative Action depends on an action that was rejected.",
    );
  }
  return undefined;
}

async function saveOutcome(
  tx: Transaction,
  command: OfflineCommand,
  householdId: string,
  guardianId: string,
  requestSignature: string,
  outcome: CommandOutcome,
  responseStatus: number,
) {
  const changeSequence = await nextCommandChangeSequence(tx, householdId);
  await tx.insert(offlineCommandOutcome).values({
    commandId: command.commandId,
    changeSequence,
    householdId,
    guardianId,
    type: command.type,
    causalPredecessorIds: command.causalPredecessorIds,
    requestSignature,
    status: outcome.status,
    responseStatus,
    result: outcome.status === "ACCEPTED" ? outcome.result : outcome.error,
  });
}

function storedOutcome(
  stored: typeof offlineCommandOutcome.$inferSelect,
): CommandOutcome {
  return stored.status === "ACCEPTED"
    ? {
        commandId: stored.commandId,
        status: "ACCEPTED",
        result: stored.result,
      }
    : {
        commandId: stored.commandId,
        status: "REJECTED",
        error: toCommandError(stored.result),
      };
}

async function dispatch(
  command: OfflineCommand,
  headers: Headers,
  householdId: string,
  guardianId: string,
  tx: Transaction,
  catalog: ReturnType<typeof createCatalogHandlers>,
  purchaseContributions: ReturnType<
    typeof createPurchaseContributionHandlers
  >,
  bankDays: ReturnType<typeof createBankDayHandlers>,
  starLedger: ReturnType<typeof createStarLedgerHandlers>,
  redemptions: ReturnType<typeof createRedemptionHandlers>,
): Promise<Response> {
  const legacyBody =
    command.type === "BANK_DAY_COMPLETE"
      ? await bankDayLegacyBody(command, tx, householdId, guardianId)
      : legacyCommandBody(command);
  if (!legacyBody) {
    return Response.json(
      {
        error: {
          code: "CAUSAL_REFERENCE_INVALID",
          message:
            "The Redemption required by this Tentative Bank Day is not available.",
        },
      },
      { status: 409 },
    );
  }
  const commandRequest = new Request(
    `http://internal/api/v1/households/${householdId}/commands`,
    {
      method: "POST",
      headers,
      body: JSON.stringify(legacyBody),
    },
  );
  const transactionContext = { guardianId, transaction: tx };
  switch (command.type) {
    case "HOUSEHOLD_DELETE": {
      const owned = await lockOwnedHousehold(tx, householdId, guardianId);
      if (!owned) return householdNotFound();
      if (owned.name !== command.payload.confirmationName) {
        return Response.json({ error: {
          code: "HOUSEHOLD_CONFIRMATION_MISMATCH",
          message: "Enter the exact Household name to permanently delete all its data.",
        } }, { status: 409 });
      }
      await tx.delete(household).where(eq(household.id, householdId));
      await tx.insert(householdDeletionReceipt).values({
        householdId, guardianId, commandId: command.commandId,
        requestDigest: deletionDigest(command),
      });
      return Response.json({ data: { deletedHouseholdId: householdId } });
    }
    case "CHILD_PROFILE_ARCHIVE":
    case "CHILD_PROFILE_RESTORE": {
      const [ownedChild] = await tx.select().from(childProfile)
        .where(and(
          eq(childProfile.id, command.payload.childProfileId),
          eq(childProfile.householdId, householdId),
        )).limit(1).for("update");
      if (!ownedChild) {
        return Response.json({ error: {
          code: "CHILD_PROFILE_NOT_FOUND", message: "That Child Profile is not available.",
        } }, { status: 404 });
      }
      if (command.type === "CHILD_PROFILE_ARCHIVE") {
        const [pending] = await tx.select({ id: redemption.id }).from(redemption)
          .where(and(
            eq(redemption.childProfileId, ownedChild.id),
            eq(redemption.householdId, householdId),
            eq(redemption.status, "PENDING"),
          )).limit(1);
        if (pending) {
          return Response.json({ error: {
            code: "CHILD_PROFILE_PENDING_REDEMPTIONS",
            message: "Resolve all pending Redemptions before archiving this Child Profile.",
          } }, { status: 409 });
        }
      }
      const [updated] = await tx.update(childProfile)
        .set({ archivedAt: command.type === "CHILD_PROFILE_ARCHIVE" ? new Date() : null, updatedAt: new Date() })
        .where(and(
          eq(childProfile.id, command.payload.childProfileId),
          eq(childProfile.householdId, householdId),
        ))
        .returning();
      if (!updated) {
        return Response.json({ error: {
          code: "CHILD_PROFILE_NOT_FOUND", message: "That Child Profile is not available.",
        } }, { status: 404 });
      }
      const profiles = await listChildProfiles(tx, householdId, guardianId, { includeArchived: true });
      return Response.json({ data: { childProfile: profiles.find((profile) => profile.id === updated.id)! } });
    }
    case "CHILD_PROFILE_CREATE": {
      const [created] = await tx
        .insert(childProfile)
        .values({
          id: command.commandId,
          householdId,
          displayName: command.payload.displayName,
          normalizedDisplayName: normalizeDisplayName(
            command.payload.displayName,
          ),
        })
        .onConflictDoNothing()
        .returning();
      if (!created) {
        return Response.json({
          error: {
            code: "CHILD_PROFILE_NAME_EXISTS",
            message: "Use a different display name in this Household.",
          },
        }, { status: 409 });
      }
      const profiles = await listChildProfiles(tx, householdId, guardianId);
      return Response.json({
        data: { childProfile: profiles.find((profile) => profile.id === created.id)! },
      }, { status: 201 });
    }
    case "CATALOG_REWARD_CREATE":
      {
        const [created] = await tx
          .insert(catalogReward)
          .values({
            id: command.commandId,
            householdId,
            name: command.payload.name,
            currentPrice: command.payload.price,
          })
          .onConflictDoNothing()
          .returning();
        return created
          ? Response.json(
              {
                data: { catalogReward: toCatalogRewardView(created) },
              },
              { status: 201 },
            )
          : Response.json(
              {
                error: {
                  code: "COMMAND_ID_CONFLICT",
                  message: "Use a new Command ID for a different action.",
                },
              },
              { status: 409 },
            );
      }
    case "CATALOG_REWARD_CHANGE_PRICE":
    case "CATALOG_REWARD_REMOVE":
    case "CATALOG_REWARD_SUSPEND":
      return catalog.update(
        commandRequest,
        householdId,
        command.payload.catalogRewardId,
        transactionContext,
      );
    case "PURCHASE_CONTRIBUTION":
      return purchaseContributions.create(
        commandRequest,
        householdId,
        transactionContext,
      );
    case "CORRECTION":
      return starLedger.correct(
        commandRequest,
        householdId,
        command.payload.ledgerEntryId,
        transactionContext,
      );
    case "ERROR_ACKNOWLEDGMENT":
      return starLedger.acknowledgeError(
        commandRequest,
        householdId,
        command.payload.ledgerEntryId,
        transactionContext,
      );
    case "BANK_DAY_COMPLETE":
      return bankDays.complete(
        commandRequest,
        householdId,
        command.payload.childProfileId,
        transactionContext,
      );
    case "STAR_AWARD":
      return starLedger.award(
        commandRequest,
        householdId,
        transactionContext,
      );
    case "REDEMPTION_CREATE":
      return redemptions.create(
        commandRequest,
        householdId,
        transactionContext,
      );
    case "REDEMPTION_FULFILL":
      return redemptions.fulfill(
        commandRequest,
        householdId,
        command.payload.redemptionId,
        transactionContext,
      );
    case "REDEMPTION_CANCEL":
      return redemptions.cancel(
        commandRequest,
        householdId,
        command.payload.redemptionId,
        transactionContext,
      );
  }
  return assertNever(command);
}

function deletionDigest(command: OfflineCommand) {
  return createHash("sha256").update(JSON.stringify(command)).digest("hex");
}

async function replayDeletion(
  db: Database | Transaction,
  householdId: string,
  guardianId: string,
  command: OfflineCommand,
): Promise<AcceptedOutcome | undefined> {
  if (command.type !== "HOUSEHOLD_DELETE") return undefined;
  const [receipt] = await db.select().from(householdDeletionReceipt)
    .where(and(
      eq(householdDeletionReceipt.householdId, householdId),
      eq(householdDeletionReceipt.guardianId, guardianId),
      eq(householdDeletionReceipt.commandId, command.commandId),
      eq(householdDeletionReceipt.requestDigest, deletionDigest(command)),
    )).limit(1);
  return receipt ? {
    commandId: command.commandId, status: "ACCEPTED",
    result: { data: { deletedHouseholdId: householdId } },
  } : undefined;
}

function commandResponse(outcomes: CommandOutcome[]) {
  return Response.json({
    data: { outcomes, cursor: encodeHouseholdCursor({ ledger: 0, commands: 0 }) },
  });
}

function legacyCommandBody(command: OfflineCommand) {
  switch (command.type) {
    case "HOUSEHOLD_DELETE":
    case "CHILD_PROFILE_ARCHIVE":
    case "CHILD_PROFILE_RESTORE":
    case "CHILD_PROFILE_CREATE":
      return command.payload;
    case "CATALOG_REWARD_CREATE":
      return { commandId: command.commandId, ...command.payload };
    case "CATALOG_REWARD_CHANGE_PRICE":
      return {
        commandId: command.commandId,
        action: "CHANGE_PRICE",
        price: command.payload.price,
      };
    case "CATALOG_REWARD_REMOVE":
      return { commandId: command.commandId, action: "REMOVE" };
    case "CATALOG_REWARD_SUSPEND":
      return { commandId: command.commandId, action: "SUSPEND" };
    case "STAR_AWARD":
    case "REDEMPTION_CREATE":
    case "PURCHASE_CONTRIBUTION":
      return { commandId: command.commandId, ...command.payload };
    case "CORRECTION":
    case "ERROR_ACKNOWLEDGMENT":
      return { commandId: command.commandId, reason: command.payload.reason };
    case "BANK_DAY_COMPLETE": {
      return {
        commandId: command.commandId,
        choice: command.payload.choice,
        acknowledgments: legacyBankDayAcknowledgments(
          command.payload.acknowledgments,
        ),
        ...(command.payload.redemptionId
          ? { redemptionId: command.payload.redemptionId }
          : {}),
      };
    }
    case "REDEMPTION_FULFILL":
      return {
        commandId: command.commandId,
        ...(command.payload.note ? { note: command.payload.note } : {}),
      };
    case "REDEMPTION_CANCEL":
      return {
        commandId: command.commandId,
        reason: command.payload.reason,
      };
  }
  return assertNever(command);
}

async function bankDayLegacyBody(
  command: Extract<OfflineCommand, { type: "BANK_DAY_COMPLETE" }>,
  tx: Transaction,
  householdId: string,
  guardianId: string,
) {
  if (command.payload.choice === "KEEP" || command.payload.redemptionId) {
    return legacyCommandBody(command);
  }
  const redemptionCommandId = command.payload.redemptionCommandId;
  if (!redemptionCommandId) {
    return undefined;
  }
  const [redemptionCommand] = await tx
    .select({ result: offlineCommandOutcome.result })
    .from(offlineCommandOutcome)
    .where(
      and(
        eq(offlineCommandOutcome.commandId, redemptionCommandId),
        eq(offlineCommandOutcome.householdId, householdId),
        eq(offlineCommandOutcome.guardianId, guardianId),
        eq(offlineCommandOutcome.status, "ACCEPTED"),
      ),
    )
    .limit(1);
  const redemption = redemptionIds(redemptionCommand?.result);
  if (!redemption) {
    return undefined;
  }
  return {
    commandId: command.commandId,
    choice: command.payload.choice,
    redemptionId: redemption.redemptionId,
    acknowledgments: legacyBankDayAcknowledgments(
      command.payload.acknowledgments,
    ),
  };
}

function legacyBankDayAcknowledgments(
  acknowledgments: Extract<
    OfflineCommand,
    { type: "BANK_DAY_COMPLETE" }
  >["payload"]["acknowledgments"],
) {
  return {
    starAwards: acknowledgments.starAwards,
    pendingRedemptions: acknowledgments.pendingRedemptions,
    balances: "availableAndReservedStars" in acknowledgments
      ? acknowledgments.availableAndReservedStars
      : acknowledgments.balances,
    upcomingCatalogChanges: acknowledgments.upcomingCatalogChanges,
  };
}

function redemptionIds(value: unknown) {
  if (!isRecord(value) || !isRecord(value.data)) {
    return undefined;
  }
  const { redemption } = value.data;
  if (!isRecord(redemption) || typeof redemption.id !== "string") {
    return undefined;
  }
  return { redemptionId: redemption.id };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function assertNever(value: never): never {
  throw new Error(`Unsupported offline command: ${String(value)}`);
}

function rejected(
  commandId: string,
  code: string,
  message: string,
): RejectedOutcome {
  return { commandId, status: "REJECTED", error: { code, message } };
}

function toCommandError(
  value: unknown,
): { code: string; message: string } {
  if (
    typeof value === "object" &&
    value !== null &&
    "error" in value &&
    typeof value.error === "object" &&
    value.error !== null &&
    "code" in value.error &&
    typeof value.error.code === "string" &&
    "message" in value.error &&
    typeof value.error.message === "string"
  ) {
    return { code: value.error.code, message: value.error.message };
  }
  if (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    typeof value.code === "string" &&
    "message" in value &&
    typeof value.message === "string"
  ) {
    return { code: value.code, message: value.message };
  }
  return {
    code: "COMMAND_REJECTED",
    message: "The server rejected this Tentative Action.",
  };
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

function invalidCommands() {
  return Response.json(
    {
      error: {
        code: "OFFLINE_COMMANDS_INVALID",
        message: "Send valid Tentative Actions to synchronize.",
      },
    },
    { status: 400 },
  );
}

function invalidCausalChain() {
  return Response.json(
    {
      error: {
        code: "CAUSAL_CHAIN_INVALID",
        message: "Tentative Actions cannot contain a causal cycle.",
      },
    },
    { status: 400 },
  );
}

async function parseBody(request: Request) {
  try {
    return processOfflineCommandsBody.safeParse(await request.json());
  } catch (error) {
    if (error instanceof SyntaxError) {
      return processOfflineCommandsBody.safeParse(undefined);
    }
    throw error;
  }
}
