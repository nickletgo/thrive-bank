import { relations, sql } from "drizzle-orm";
import {
  pgTable,
  text,
  timestamp,
  boolean,
  check,
  index,
  integer,
  jsonb,
  serial,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").default(false).notNull(),
  image: text("image"),
  createdAt: timestamp("created_at").defaultNow().notNull(),
  updatedAt: timestamp("updated_at")
    .defaultNow()
    .$onUpdate(() => /* @__PURE__ */ new Date())
    .notNull(),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at").notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_userId_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at"),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at"),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("account_userId_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const household = pgTable(
  "household",
  {
    id: text("id").primaryKey(),
    ownerGuardianId: text("owner_guardian_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    timeZone: text("time_zone").notNull(),
    bankDay: integer("bank_day").notNull(),
    currency: text("currency").notNull(),
    conversionRateStars: integer("conversion_rate_stars").notNull(),
    conversionRateMinorUnits: integer("conversion_rate_minor_units").notNull(),
    awardWarningThreshold: integer("award_warning_threshold").notNull(),
    ledgerChangeSequence: integer("ledger_change_sequence")
      .default(0)
      .notNull(),
    commandChangeSequence: integer("command_change_sequence")
      .default(0)
      .notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index("household_owner_guardian_id_idx").on(table.ownerGuardianId),
    check(
      "household_bank_day_check",
      sql`${table.bankDay} between 0 and 6`,
    ),
    check(
      "household_conversion_rate_stars_check",
      sql`${table.conversionRateStars} > 0`,
    ),
    check(
      "household_conversion_rate_minor_units_check",
      sql`${table.conversionRateMinorUnits} > 0`,
    ),
    check(
      "household_award_warning_threshold_check",
      sql`${table.awardWarningThreshold} > 0`,
    ),
  ],
);

export const householdDeletionReceipt = pgTable("household_deletion_receipt", {
  householdId: text("household_id").primaryKey(),
  guardianId: text("guardian_id").notNull().references(() => user.id, { onDelete: "cascade" }),
  commandId: text("command_id").notNull().unique(),
  requestDigest: text("request_digest").notNull(),
});

export const productEvent = pgTable(
  "product_event",
  {
    id: serial("id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    outcome: text("outcome").notNull(),
    occurredAt: timestamp("occurred_at").notNull(),
  },
  (table) => [
    index("product_event_household_occurred_at_idx").on(table.householdId, table.occurredAt),
    index("product_event_occurred_at_idx").on(table.occurredAt),
    check(
      "product_event_type_check",
      sql`${table.type} in ('STAR_AWARD', 'REDEMPTION_RESERVED', 'REDEMPTION_FULFILLED', 'REDEMPTION_CANCELLED', 'PURCHASE_CONTRIBUTION', 'CORRECTION', 'ERROR_ACKNOWLEDGMENT', 'BANK_DAY_COMPLETED')`,
    ),
    check("product_event_outcome_check", sql`${table.outcome} = 'ACCEPTED'`),
  ],
);

export const childProfile = pgTable(
  "child_profile",
  {
    id: text("id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    displayName: text("display_name").notNull(),
    normalizedDisplayName: text("normalized_display_name").notNull(),
    archivedAt: timestamp("archived_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index("child_profile_household_id_idx").on(table.householdId),
    uniqueIndex("child_profile_household_normalized_name_unique").on(
      table.householdId,
      table.normalizedDisplayName,
    ),
  ],
);

export const starAwardPreset = pgTable(
  "star_award_preset",
  {
    id: text("id").primaryKey(),
    childProfileId: text("child_profile_id")
      .notNull()
      .references(() => childProfile.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    note: text("note").notNull(),
  },
  (table) => [
    index("star_award_preset_child_profile_id_idx").on(table.childProfileId),
    check("star_award_preset_positive_amount", sql`${table.amount} > 0`),
  ],
);

export const ledgerEntry = pgTable(
  "ledger_entry",
  {
    id: text("id").primaryKey(),
    sequence: serial("sequence").notNull().unique(),
    changeSequence: integer("change_sequence").notNull(),
    householdId: text("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    childProfileId: text("child_profile_id")
      .notNull()
      .references(() => childProfile.id, { onDelete: "cascade" }),
    guardianId: text("guardian_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    redemptionId: text("redemption_id").references(() => redemption.id, {
      onDelete: "cascade",
    }),
    correctedEntryId: text("corrected_entry_id").references(
      (): AnyPgColumn => ledgerEntry.id,
      { onDelete: "cascade" },
    ),
    commandId: text("command_id").notNull().unique(),
    type: text("type").notNull(),
    starDelta: integer("star_delta").notNull(),
    availableStarsAfter: integer("available_stars_after").notNull(),
    note: text("note"),
    itemPriceMinorUnits: integer("item_price_minor_units"),
    currency: text("currency"),
    conversionRateStars: integer("conversion_rate_stars"),
    conversionRateMinorUnits: integer("conversion_rate_minor_units"),
    roundedValueMinorUnits: integer("rounded_value_minor_units"),
    acceptedAt: timestamp("accepted_at").defaultNow().notNull(),
  },
  (table) => [
    index("ledger_entry_household_sequence_idx").on(
      table.householdId,
      table.sequence,
    ),
    uniqueIndex("ledger_entry_household_change_sequence_unique").on(
      table.householdId,
      table.changeSequence,
    ),
    index("ledger_entry_child_profile_id_idx").on(table.childProfileId),
    index("ledger_entry_redemption_id_idx").on(table.redemptionId),
    uniqueIndex("ledger_entry_corrected_entry_id_unique").on(
      table.correctedEntryId,
    ),
    check(
      "ledger_entry_type_check",
      sql`${table.type} in ('STAR_AWARD', 'REDEMPTION_RESERVED', 'REDEMPTION_FULFILLED', 'REDEMPTION_CANCELLED', 'PURCHASE_CONTRIBUTION', 'CORRECTION', 'ERROR_ACKNOWLEDGMENT')`,
    ),
    check(
      "ledger_entry_star_delta_check",
      sql`(
        (${table.type} = 'STAR_AWARD' and ${table.starDelta} > 0)
        or (${table.type} = 'REDEMPTION_RESERVED' and ${table.starDelta} < 0)
        or (${table.type} = 'REDEMPTION_FULFILLED' and ${table.starDelta} = 0)
        or (${table.type} = 'REDEMPTION_CANCELLED' and ${table.starDelta} > 0)
        or (${table.type} = 'PURCHASE_CONTRIBUTION' and ${table.starDelta} < 0)
        or (${table.type} = 'CORRECTION' and ${table.starDelta} <> 0)
        or (${table.type} = 'ERROR_ACKNOWLEDGMENT' and ${table.starDelta} = 0)
      )`,
    ),
    check(
      "ledger_entry_corrected_entry_id_check",
      sql`(
        (${table.type} in ('CORRECTION', 'ERROR_ACKNOWLEDGMENT') and ${table.correctedEntryId} is not null)
        or (${table.type} not in ('CORRECTION', 'ERROR_ACKNOWLEDGMENT') and ${table.correctedEntryId} is null)
      )`,
    ),
    check(
      "ledger_entry_available_stars_after_check",
      sql`${table.availableStarsAfter} >= 0`,
    ),
    check(
      "ledger_entry_note_check",
      sql`${table.type} = 'REDEMPTION_FULFILLED' or ${table.note} is not null`,
    ),
    check(
      "ledger_entry_purchase_contribution_check",
      sql`(
        (
          ${table.type} = 'PURCHASE_CONTRIBUTION'
          and ${table.itemPriceMinorUnits} > 0
          and ${table.currency} is not null
          and ${table.conversionRateStars} > 0
          and ${table.conversionRateMinorUnits} > 0
          and ${table.roundedValueMinorUnits} >= 0
          and ${table.roundedValueMinorUnits} <= ${table.itemPriceMinorUnits}
        )
        or (
          ${table.type} <> 'PURCHASE_CONTRIBUTION'
          and ${table.itemPriceMinorUnits} is null
          and ${table.currency} is null
          and ${table.conversionRateStars} is null
          and ${table.conversionRateMinorUnits} is null
          and ${table.roundedValueMinorUnits} is null
        )
      )`,
    ),
  ],
);

export const purchaseContributionCommand = pgTable(
  "purchase_contribution_command",
  {
    commandId: text("command_id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    guardianId: text("guardian_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    childProfileId: text("child_profile_id")
      .notNull()
      .references(() => childProfile.id, { onDelete: "cascade" }),
    ledgerEntryId: text("ledger_entry_id")
      .notNull()
      .unique()
      .references(() => ledgerEntry.id, { onDelete: "cascade" }),
    requestSignature: text("request_signature").notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("purchase_contribution_command_household_id_idx").on(
      table.householdId,
    ),
  ],
);

export const catalogReward = pgTable(
  "catalog_reward",
  {
    id: text("id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    currentPrice: integer("current_price").notNull(),
    activeAt: timestamp("active_at").defaultNow().notNull(),
    scheduledChangeType: text("scheduled_change_type"),
    scheduledPrice: integer("scheduled_price"),
    scheduledEffectiveAt: timestamp("scheduled_effective_at"),
    suspendedAt: timestamp("suspended_at"),
    removedAt: timestamp("removed_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index("catalog_reward_household_id_idx").on(table.householdId),
    check("catalog_reward_current_price_check", sql`${table.currentPrice} > 0`),
    check(
      "catalog_reward_scheduled_change_check",
      sql`(
        (${table.scheduledChangeType} is null and ${table.scheduledPrice} is null and ${table.scheduledEffectiveAt} is null)
        or (${table.scheduledChangeType} = 'PRICE_CHANGE' and ${table.scheduledPrice} > 0 and ${table.scheduledEffectiveAt} is not null)
        or (${table.scheduledChangeType} = 'REMOVAL' and ${table.scheduledPrice} is null and ${table.scheduledEffectiveAt} is not null)
      )`,
    ),
  ],
);

export const catalogCommand = pgTable(
  "catalog_command",
  {
    commandId: text("command_id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    guardianId: text("guardian_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    rewardId: text("reward_id").notNull(),
    requestSignature: text("request_signature").notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("catalog_command_household_id_idx").on(table.householdId),
  ],
);

export const redemption = pgTable(
  "redemption",
  {
    id: text("id").primaryKey(),
    householdId: text("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    childProfileId: text("child_profile_id")
      .notNull()
      .references(() => childProfile.id, { onDelete: "cascade" }),
    catalogRewardId: text("catalog_reward_id")
      .notNull()
      .references(() => catalogReward.id, { onDelete: "restrict" }),
    guardianId: text("guardian_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    rewardName: text("reward_name").notNull(),
    price: integer("price").notNull(),
    status: text("status").notNull(),
    fulfillmentNote: text("fulfillment_note"),
    fulfilledByGuardianId: text("fulfilled_by_guardian_id").references(
      () => user.id,
      { onDelete: "restrict" },
    ),
    cancellationReason: text("cancellation_reason"),
    cancelledByGuardianId: text("cancelled_by_guardian_id").references(
      () => user.id,
      { onDelete: "restrict" },
    ),
    resolvedAt: timestamp("resolved_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => /* @__PURE__ */ new Date())
      .notNull(),
  },
  (table) => [
    index("redemption_household_id_idx").on(table.householdId),
    index("redemption_child_profile_id_idx").on(table.childProfileId),
    index("redemption_child_profile_status_idx").on(
      table.childProfileId,
      table.status,
    ),
    check("redemption_price_check", sql`${table.price} > 0`),
    check(
      "redemption_status_check",
      sql`${table.status} in ('PENDING', 'FULFILLED', 'CANCELLED')`,
    ),
    check(
      "redemption_status_fields_check",
      sql`(
        (
          ${table.status} = 'PENDING'
          and ${table.fulfillmentNote} is null
          and ${table.fulfilledByGuardianId} is null
          and ${table.cancellationReason} is null
          and ${table.cancelledByGuardianId} is null
          and ${table.resolvedAt} is null
        )
        or (
          ${table.status} = 'FULFILLED'
          and ${table.fulfilledByGuardianId} is not null
          and ${table.cancellationReason} is null
          and ${table.cancelledByGuardianId} is null
          and ${table.resolvedAt} is not null
        )
        or (
          ${table.status} = 'CANCELLED'
          and ${table.fulfillmentNote} is null
          and ${table.fulfilledByGuardianId} is null
          and ${table.cancellationReason} is not null
          and ${table.cancelledByGuardianId} is not null
          and ${table.resolvedAt} is not null
        )
      )`,
    ),
  ],
);

export const bankDayCompletion = pgTable(
  "bank_day_completion",
  {
    id: text("id").primaryKey(),
    commandId: text("command_id").notNull().unique(),
    householdId: text("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    childProfileId: text("child_profile_id")
      .notNull()
      .references(() => childProfile.id, { onDelete: "cascade" }),
    guardianId: text("guardian_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    scheduledFor: timestamp("scheduled_for").notNull(),
    reviewStartedAt: timestamp("review_started_at").notNull(),
    choice: text("choice").notNull(),
    redemptionId: text("redemption_id").references(() => redemption.id, {
      onDelete: "restrict",
    }),
    requestSignature: text("request_signature").notNull(),
    result: jsonb("result").notNull(),
    completedAt: timestamp("completed_at").notNull(),
  },
  (table) => [
    index("bank_day_completion_household_id_idx").on(table.householdId),
    index("bank_day_completion_child_profile_id_idx").on(table.childProfileId),
    uniqueIndex("bank_day_completion_child_scheduled_unique").on(
      table.childProfileId,
      table.scheduledFor,
    ),
    check(
      "bank_day_completion_choice_check",
      sql`${table.choice} in ('KEEP', 'REDEEM')`,
    ),
    check(
      "bank_day_completion_redemption_check",
      sql`(
        (${table.choice} = 'KEEP' and ${table.redemptionId} is null)
        or (${table.choice} = 'REDEEM' and ${table.redemptionId} is not null)
      )`,
    ),
  ],
);

export const offlineCommandOutcome = pgTable(
  "offline_command_outcome",
  {
    commandId: text("command_id").primaryKey(),
    sequence: serial("sequence").notNull().unique(),
    changeSequence: integer("change_sequence").notNull(),
    householdId: text("household_id")
      .notNull()
      .references(() => household.id, { onDelete: "cascade" }),
    guardianId: text("guardian_id")
      .notNull()
      .references(() => user.id, { onDelete: "restrict" }),
    type: text("type").notNull(),
    causalPredecessorIds: jsonb("causal_predecessor_ids")
      .$type<string[]>()
      .notNull(),
    requestSignature: text("request_signature").notNull(),
    status: text("status").notNull(),
    responseStatus: integer("response_status").notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => [
    index("offline_command_outcome_household_sequence_idx").on(
      table.householdId,
      table.sequence,
    ),
    uniqueIndex("offline_command_outcome_household_change_sequence_unique").on(
      table.householdId,
      table.changeSequence,
    ),
    check(
      "offline_command_outcome_status_check",
      sql`${table.status} in ('ACCEPTED', 'REJECTED')`,
    ),
  ],
);

export const userRelations = relations(user, ({ many }) => ({
  sessions: many(session),
  accounts: many(account),
  households: many(household),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const householdRelations = relations(household, ({ one, many }) => ({
  ownerGuardian: one(user, {
    fields: [household.ownerGuardianId],
    references: [user.id],
  }),
  childProfiles: many(childProfile),
  ledgerEntries: many(ledgerEntry),
  catalogRewards: many(catalogReward),
  redemptions: many(redemption),
  purchaseContributionCommands: many(purchaseContributionCommand),
  bankDayCompletions: many(bankDayCompletion),
  offlineCommandOutcomes: many(offlineCommandOutcome),
}));

export const childProfileRelations = relations(
  childProfile,
  ({ one, many }) => ({
  household: one(household, {
    fields: [childProfile.householdId],
    references: [household.id],
  }),
    ledgerEntries: many(ledgerEntry),
    purchaseContributionCommands: many(purchaseContributionCommand),
    bankDayCompletions: many(bankDayCompletion),
  }),
);

export const ledgerEntryRelations = relations(ledgerEntry, ({ one }) => ({
  household: one(household, {
    fields: [ledgerEntry.householdId],
    references: [household.id],
  }),
  childProfile: one(childProfile, {
    fields: [ledgerEntry.childProfileId],
    references: [childProfile.id],
  }),
  guardian: one(user, {
    fields: [ledgerEntry.guardianId],
    references: [user.id],
  }),
  redemption: one(redemption, {
    fields: [ledgerEntry.redemptionId],
    references: [redemption.id],
  }),
  correctedEntry: one(ledgerEntry, {
    fields: [ledgerEntry.correctedEntryId],
    references: [ledgerEntry.id],
    relationName: "ledgerEntryCorrection",
  }),
  resolution: one(ledgerEntry, {
    fields: [ledgerEntry.id],
    references: [ledgerEntry.correctedEntryId],
    relationName: "ledgerEntryCorrection",
  }),
}));

export const catalogRewardRelations = relations(catalogReward, ({ one }) => ({
  household: one(household, {
    fields: [catalogReward.householdId],
    references: [household.id],
  }),
}));

export const redemptionRelations = relations(redemption, ({ one }) => ({
  household: one(household, {
    fields: [redemption.householdId],
    references: [household.id],
  }),
  childProfile: one(childProfile, {
    fields: [redemption.childProfileId],
    references: [childProfile.id],
  }),
  catalogReward: one(catalogReward, {
    fields: [redemption.catalogRewardId],
    references: [catalogReward.id],
  }),
  guardian: one(user, {
    fields: [redemption.guardianId],
    references: [user.id],
  }),
}));

export const purchaseContributionCommandRelations = relations(
  purchaseContributionCommand,
  ({ one }) => ({
    household: one(household, {
      fields: [purchaseContributionCommand.householdId],
      references: [household.id],
    }),
    childProfile: one(childProfile, {
      fields: [purchaseContributionCommand.childProfileId],
      references: [childProfile.id],
    }),
    guardian: one(user, {
      fields: [purchaseContributionCommand.guardianId],
      references: [user.id],
    }),
    ledgerEntry: one(ledgerEntry, {
      fields: [purchaseContributionCommand.ledgerEntryId],
      references: [ledgerEntry.id],
    }),
  }),
);

export const bankDayCompletionRelations = relations(
  bankDayCompletion,
  ({ one }) => ({
    household: one(household, {
      fields: [bankDayCompletion.householdId],
      references: [household.id],
    }),
    childProfile: one(childProfile, {
      fields: [bankDayCompletion.childProfileId],
      references: [childProfile.id],
    }),
    guardian: one(user, {
      fields: [bankDayCompletion.guardianId],
      references: [user.id],
    }),
    redemption: one(redemption, {
      fields: [bankDayCompletion.redemptionId],
      references: [redemption.id],
    }),
  }),
);

export const offlineCommandOutcomeRelations = relations(
  offlineCommandOutcome,
  ({ one }) => ({
    household: one(household, {
      fields: [offlineCommandOutcome.householdId],
      references: [household.id],
    }),
    guardian: one(user, {
      fields: [offlineCommandOutcome.guardianId],
      references: [user.id],
    }),
  }),
);
