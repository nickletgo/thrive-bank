import { z } from "zod";
import { errorDetailSchema } from "@/contracts/shared";
import { commandResultSchema, getCommandResultSchemas } from "@/contracts/command-results";
export { householdDeletionResultSchema } from "@/contracts/command-results";

const commandId = z.string().uuid();
const predecessorIds = z.array(commandId).max(100);
const shortNote = z
  .string()
  .transform((value) => value.trim().replaceAll(/\s+/gu, " "))
  .pipe(z.string().min(1).max(120));

const createChildProfileCommand = z
  .object({
    commandId,
    type: z.literal("CHILD_PROFILE_CREATE"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        displayName: z
          .string()
          .transform((value) => value.trim().replaceAll(/\s+/gu, " "))
          .pipe(z.string().min(1).max(80)),
      })
      .strict(),
  })
  .strict();

const createCatalogRewardCommand = z
  .object({
    commandId,
    type: z.literal("CATALOG_REWARD_CREATE"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        name: z.string().trim().min(1).max(80),
        price: z.number().int().positive().max(2_147_483_647),
      })
      .strict(),
  })
  .strict();

const changeCatalogRewardPriceCommand = z
  .object({
    commandId,
    type: z.literal("CATALOG_REWARD_CHANGE_PRICE"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        catalogRewardId: z.string().uuid(),
        price: z.number().int().positive().max(2_147_483_647),
      })
      .strict(),
  })
  .strict();

const removeCatalogRewardCommand = z
  .object({
    commandId,
    type: z.literal("CATALOG_REWARD_REMOVE"),
    causalPredecessorIds: predecessorIds,
    payload: z.object({ catalogRewardId: z.string().uuid() }).strict(),
  })
  .strict();

const suspendCatalogRewardCommand = z
  .object({
    commandId,
    type: z.literal("CATALOG_REWARD_SUSPEND"),
    causalPredecessorIds: predecessorIds,
    payload: z.object({ catalogRewardId: z.string().uuid() }).strict(),
  })
  .strict();

const starAwardCommand = z
  .object({
    commandId,
    type: z.literal("STAR_AWARD"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        childProfileId: z.string().uuid(),
        amount: z.number().int().positive(),
        note: shortNote,
        thresholdAcknowledgment: z
          .object({
            childProfileId: z.string().uuid(),
            amount: z.number().int().positive(),
            note: shortNote,
          })
          .strict()
          .optional(),
      })
      .strict(),
  })
  .strict();

const createRedemptionCommand = z
  .object({
    commandId,
    type: z.literal("REDEMPTION_CREATE"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        childProfileId: z.string().uuid(),
        catalogRewardId: z.string().uuid(),
      })
      .strict(),
  })
  .strict();

const fulfillRedemptionCommand = z
  .object({
    commandId,
    type: z.literal("REDEMPTION_FULFILL"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        redemptionId: z.string().uuid(),
        note: shortNote.optional(),
      })
      .strict(),
  })
  .strict();

const cancelRedemptionCommand = z
  .object({
    commandId,
    type: z.literal("REDEMPTION_CANCEL"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        redemptionId: z.string().uuid(),
        reason: shortNote,
      })
      .strict(),
  })
  .strict();

const purchaseContributionCommand = z
  .object({
    commandId,
    type: z.literal("PURCHASE_CONTRIBUTION"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        childProfileId: z.string().uuid(),
        itemDescription: shortNote,
        itemPriceMinorUnits: z.number().int().positive().safe(),
        starAmount: z.number().int().positive().safe(),
      })
      .strict(),
  })
  .strict();

const correctionCommand = z
  .object({
    commandId,
    type: z.literal("CORRECTION"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        ledgerEntryId: z.string().uuid(),
        reason: shortNote,
      })
      .strict(),
  })
  .strict();

const errorAcknowledgmentCommand = z
  .object({
    commandId,
    type: z.literal("ERROR_ACKNOWLEDGMENT"),
    causalPredecessorIds: predecessorIds,
    payload: z
      .object({
        ledgerEntryId: z.string().uuid(),
        reason: shortNote,
      })
      .strict(),
  })
  .strict();

const bankDayPayload = z
  .object({
    childProfileId: z.string().uuid(),
    choice: z.enum(["KEEP", "REDEEM"]),
    redemptionId: z.string().uuid().optional(),
    redemptionCommandId: z.string().uuid().optional(),
    // Preserve the wire shape so stored commands keep their replay signatures.
    acknowledgments: z.union([
      z.object({
        starAwards: z.literal(true),
        pendingRedemptions: z.literal(true),
        availableAndReservedStars: z.literal(true),
        upcomingCatalogChanges: z.literal(true),
      }).strict(),
      z.object({
        starAwards: z.literal(true),
        pendingRedemptions: z.literal(true),
        balances: z.literal(true),
        upcomingCatalogChanges: z.literal(true),
      }).strict(),
    ]),
  })
  .strict()
  .superRefine((value, context) => {
    if (
      (value.choice === "KEEP" &&
        (value.redemptionId || value.redemptionCommandId)) ||
      (value.choice === "REDEEM" &&
        Boolean(value.redemptionId) === Boolean(value.redemptionCommandId))
    ) {
      context.addIssue({
        code: "custom",
        message: "A Redemption is required only for a redeem choice.",
      });
    }
  });

const completeBankDayCommand = z
  .object({
    commandId,
    type: z.literal("BANK_DAY_COMPLETE"),
    causalPredecessorIds: predecessorIds,
    payload: bankDayPayload,
  })
  .strict();

export const offlineCommandSchema = z.discriminatedUnion("type", [
  createChildProfileCommand,
  z.object({
    commandId,
    type: z.literal("HOUSEHOLD_DELETE"),
    causalPredecessorIds: predecessorIds,
    payload: z.object({ confirmationName: z.string().min(1).max(80) }).strict(),
  }).strict(),
  z.object({
    commandId,
    type: z.literal("CHILD_PROFILE_ARCHIVE"),
    causalPredecessorIds: predecessorIds,
    payload: z.object({ childProfileId: z.string().uuid() }).strict(),
  }).strict(),
  z.object({
    commandId,
    type: z.literal("CHILD_PROFILE_RESTORE"),
    causalPredecessorIds: predecessorIds,
    payload: z.object({ childProfileId: z.string().uuid() }).strict(),
  }).strict(),
  createCatalogRewardCommand,
  changeCatalogRewardPriceCommand,
  removeCatalogRewardCommand,
  suspendCatalogRewardCommand,
  starAwardCommand,
  createRedemptionCommand,
  fulfillRedemptionCommand,
  cancelRedemptionCommand,
  purchaseContributionCommand,
  correctionCommand,
  errorAcknowledgmentCommand,
  completeBankDayCommand,
]);

export const processOfflineCommandsBody = z
  .object({
    commands: z.array(offlineCommandSchema).min(1).max(100),
  })
  .strict();

export type OfflineCommand = z.infer<
  typeof processOfflineCommandsBody
>["commands"][number];

export const commandResultSchemas = getCommandResultSchemas();

export type CommandResult<Type extends OfflineCommand["type"]> =
  z.infer<(typeof commandResultSchemas)[Type]>;

export const acceptedCommandOutcomeSchema = z.object({
  commandId: z.uuid(),
  status: z.literal("ACCEPTED"),
  result: commandResultSchema,
});
export const rejectedCommandOutcomeSchema = z.object({
  commandId: z.uuid(),
  status: z.literal("REJECTED"),
  error: errorDetailSchema,
});
export const syncResponseSchema = z.object({
  data: z.object({
    outcomes: z.array(z.discriminatedUnion("status", [
      acceptedCommandOutcomeSchema,
      rejectedCommandOutcomeSchema,
    ])),
    cursor: z.string(),
  }),
});
export type SyncResponse = z.infer<typeof syncResponseSchema>;
