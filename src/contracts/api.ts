import { z } from "zod";

import * as auth from "@/server/auth/contract";
import * as households from "@/server/households/contract";
import * as profiles from "@/server/child-profiles/contract";
import * as catalog from "@/server/catalog/contract";
import * as ledger from "@/server/star-ledger/contract";
import * as presets from "@/server/star-award-presets/contract";
import * as redemptions from "@/server/redemptions/contract";
import * as contributions from "@/server/purchase-contributions/contract";
import * as bankDays from "@/server/bank-days/contract";
import * as commands from "@/server/offline-commands/contract";
import { productEventSummaryResponseSchema } from "@/server/product-events/contract";
import { browserDiagnosticBody, browserDiagnosticResponseSchema } from "@/server/observability/contract";
import { errorResponseSchema } from "./shared";

export type Operation = {
  summary: string;
  description?: string;
  body?: z.ZodType;
  query?: Record<string, { schema: z.ZodType; description: string }>;
  responses: Record<number, z.ZodType | null>;
  public?: boolean;
};

const authenticated = { 401: errorResponseSchema };
const owned = { ...authenticated, 404: errorResponseSchema };
const commandErrors = { ...owned, 400: errorResponseSchema, 409: errorResponseSchema };

export const api = {
  "/api/v1/auth/code": {
    post: {
      summary: "Request a Guardian passwordless sign-in code",
      public: true,
      body: auth.requestCodeBody,
      responses: { 202: auth.requestCodeResponseSchema, 400: errorResponseSchema, 403: errorResponseSchema, 503: errorResponseSchema },
    },
  },
  "/api/v1/auth/session": {
    post: {
      summary: "Create a Guardian session using an email code",
      public: true,
      body: auth.signInBody,
      responses: { 200: auth.guardianResponseSchema, 400: errorResponseSchema, 403: errorResponseSchema },
    },
    delete: {
      summary: "End the current Guardian session",
      responses: { 204: null, 400: errorResponseSchema, ...authenticated },
    },
  },
  "/api/v1/guardian": {
    get: {
      summary: "Read the authenticated Guardian",
      responses: { 200: auth.guardianResponseSchema, ...authenticated },
    },
  },
  "/api/v1/diagnostics": {
    post: {
      summary: "Report a categorical browser failure without personal data",
      body: browserDiagnosticBody,
      responses: { 202: browserDiagnosticResponseSchema, 400: errorResponseSchema, 503: errorResponseSchema, ...authenticated },
    },
  },
  "/api/v1/households": {
    get: {
      summary: "List owned Households",
      responses: { 200: households.householdListResponseSchema, ...authenticated },
    },
    post: {
      summary: "Create and configure a Household",
      body: households.createHouseholdBody,
      responses: { 201: households.householdResponseSchema, 400: errorResponseSchema, ...authenticated },
    },
  },
  "/api/v1/households/{householdId}": {
    get: {
      summary: "Read an owned Household",
      responses: { 200: households.householdResponseSchema, ...owned },
    },
    patch: {
      summary: "Update mutable Household rules",
      description: "Currency and Conversion Rate are immutable after setup. At least one mutable field is required.",
      body: households.updateHouseholdBody,
      responses: { 200: households.householdResponseSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/child-profiles": {
    get: {
      summary: "List Child Profiles and derived Stars",
      query: {
        includeArchived: {
          schema: z.boolean().default(false),
          description: "Include archived Child Profiles for lifecycle management and History.",
        },
      },
      responses: { 200: profiles.childProfileListResponseSchema, ...owned },
    },
    post: {
      summary: "Create a minimal Child Profile",
      description: "Display names trim and collapse whitespace and compare case-insensitively within a Household.",
      body: profiles.createChildProfileBody,
      responses: { 201: profiles.childProfileResponseSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/catalog": {
    get: {
      summary: "List current and upcoming Catalog Reward states",
      responses: { 200: catalog.catalogRewardListResponseSchema, ...owned },
    },
    post: {
      summary: "Create a Catalog Reward",
      body: catalog.createCatalogRewardBody,
      responses: { 200: catalog.catalogRewardResponseSchema, 201: catalog.catalogRewardResponseSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/catalog/{rewardId}": {
    patch: {
      summary: "Schedule a Catalog change or suspend a reward",
      description: "Price changes and normal removals apply at the next Earning Period. Suspension is immediate.",
      body: catalog.updateCatalogRewardBody,
      responses: { 200: catalog.catalogRewardResponseSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/star-awards": {
    post: {
      summary: "Record an attributed Star Award",
      description: "Threshold acknowledgment must match the exact child, amount and normalized note.",
      body: ledger.createStarAwardBody,
      responses: { 200: ledger.starAwardResultSchema, 201: ledger.starAwardResultSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/child-profiles/{childProfileId}/ledger": {
    get: {
      summary: "Read the complete Star Ledger and opaque cursor",
      responses: { 200: ledger.childLedgerResultSchema, ...owned },
    },
  },
  "/api/v1/households/{householdId}/child-profiles/{childProfileId}/star-award-presets": {
    get: {
      summary: "List Star Award presets for an active Child Profile",
      responses: { 200: presets.starAwardPresetListResponse, ...owned },
    },
    post: {
      summary: "Create a Star Award preset for an active Child Profile",
      description: "Notes trim and collapse whitespace. Saving a preset does not award Stars. Reusing an optional preset ID for the same active Child Profile returns the current preset without changing it.",
      body: presets.starAwardPresetCreateInput,
      responses: { 200: presets.starAwardPresetResponse, 201: presets.starAwardPresetResponse, 400: errorResponseSchema, ...owned },
    },
  },
  "/api/v1/households/{householdId}/child-profiles/{childProfileId}/star-award-presets/{presetId}": {
    patch: {
      summary: "Replace the Star Award preset amount and note",
      body: presets.starAwardPresetInput,
      responses: { 200: presets.starAwardPresetResponse, 400: errorResponseSchema, ...owned },
    },
  },
  "/api/v1/households/{householdId}/ledger-entries/{ledgerEntryId}/corrections": {
    post: {
      summary: "Correct an eligible Ledger Entry without erasing history",
      body: ledger.createCorrectionBody,
      responses: { 200: ledger.correctionResultSchema, 201: ledger.correctionResultSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/ledger-entries/{ledgerEntryId}/error-acknowledgments": {
    post: {
      summary: "Acknowledge an adult ledger mistake without changing Stars",
      body: ledger.createErrorAcknowledgmentBody,
      responses: { 200: ledger.errorAcknowledgmentResultSchema, 201: ledger.errorAcknowledgmentResultSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/redemptions": {
    get: {
      summary: "List Household Redemptions",
      query: {
        status: {
          schema: redemptions.redemptionStatusSchema,
          description: "Filter by Redemption status; omit for all statuses.",
        },
        childProfileId: { schema: z.uuid(), description: "Filter by Child Profile." },
      },
      responses: { 200: redemptions.redemptionListResponseSchema, ...owned },
    },
    post: {
      summary: "Reserve Available Stars for a Catalog Reward",
      body: redemptions.createRedemptionBody,
      responses: { 200: redemptions.redemptionCommandResultSchema, 201: redemptions.redemptionCommandResultSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/redemptions/{redemptionId}/fulfill": {
    post: {
      summary: "Fulfill a pending Redemption",
      body: redemptions.fulfillRedemptionBody,
      responses: { 200: redemptions.redemptionCommandResultSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/redemptions/{redemptionId}/cancel": {
    post: {
      summary: "Cancel an unfulfilled Redemption with a reason",
      body: redemptions.cancelRedemptionBody,
      responses: { 200: redemptions.redemptionCommandResultSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/purchase-contributions": {
    post: {
      summary: "Confirm a Purchase Contribution at the fixed Conversion Rate",
      body: contributions.createPurchaseContributionBody,
      responses: { 200: contributions.purchaseContributionResultSchema, 201: contributions.purchaseContributionResultSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/bank-days/{childProfileId}": {
    get: {
      summary: "Read one child's required Bank Day review",
      responses: { 200: bankDays.bankDayResponseSchema, ...owned },
    },
    post: {
      summary: "Complete a Bank Day after acknowledging the review",
      description: "A REDEEM choice requires a pending Redemption ID; a KEEP choice must omit it.",
      body: bankDays.completeBankDayBody,
      responses: { 200: bankDays.bankDayCompletionResultSchema, 201: bankDays.bankDayCompletionResultSchema, ...commandErrors },
    },
  },
  "/api/v1/households/{householdId}/changes": {
    get: {
      summary: "Read incremental Household changes",
      query: {
        cursor: { schema: z.string(), description: "Opaque server-issued cursor. Omit for the initial page; never interpret or construct it." },
      },
      responses: { 200: ledger.changesResponseSchema, 400: errorResponseSchema, ...owned },
    },
  },
  "/api/v1/households/{householdId}/commands": {
    post: {
      summary: "Reconcile causally ordered Tentative Actions",
      description: "Each Command ID returns its original accepted or rejected outcome. Household deletion returns a minimal deletion receipt, including on retry, without retaining Household history.",
      body: commands.processOfflineCommandsBody,
      responses: { 200: commands.syncResponseSchema, 400: errorResponseSchema, ...owned },
    },
  },
  "/api/v1/households/{householdId}/product-events": {
    get: {
      summary: "Read the Household's first-party pilot event summary",
      description: "Aggregated counts within the detailed-event retention window; contains no notes or child identity.",
      responses: { 200: productEventSummaryResponseSchema, ...owned },
    },
  },
} satisfies Record<string, Record<string, Operation>>;

export type Api = typeof api;
export type ApiPath = keyof Api;
export type ApiMethod<Path extends ApiPath> = keyof Api[Path];
export type ApiResponse<
  Path extends ApiPath,
  Method extends ApiMethod<Path>,
  Status extends keyof (Api[Path][Method] extends Operation ? Api[Path][Method]["responses"] : never),
> = Api[Path][Method] extends { responses: Record<Status, infer Schema> }
  ? Schema extends z.ZodType ? z.infer<Schema> : undefined
  : never;
export type ApiRequest<Path extends ApiPath, Method extends ApiMethod<Path>> =
  Api[Path][Method] extends { body: infer Schema extends z.ZodType }
    ? z.input<Schema>
    : never;
