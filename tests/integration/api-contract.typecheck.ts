import type { ApiRequest, ApiResponse } from "@/contracts/api";
import type { z } from "zod";
import type { errorResponseSchema } from "@/contracts/shared";
import type { GuardianResponse, RequestCodeInput, SignInInput } from "@/server/auth/contract";
import type { BankDayCompletionResult, BankDayReview, CompleteBankDayInput } from "@/server/bank-days/contract";
import type { CatalogRewardResponse, CatalogRewardView, CreateCatalogRewardInput, UpdateCatalogRewardInput } from "@/server/catalog/contract";
import type { ChildProfileResponse, ChildProfileView } from "@/server/child-profiles/contract";
import type { CreateHouseholdInput, HouseholdListResponse, HouseholdResponse, HouseholdView } from "@/server/households/contract";
import type { OfflineCommand, SyncResponse } from "@/server/offline-commands/contract";
import type { BrowserDiagnosticResponse } from "@/server/observability/contract";
import type { ProductEventSummaryResponse } from "@/server/product-events/contract";
import type { CreatePurchaseContributionInput, PurchaseContributionResult } from "@/server/purchase-contributions/contract";
import type { CancelRedemptionInput, CreateRedemptionInput, FulfillRedemptionInput, RedemptionCommandResult, RedemptionListResponse, RedemptionView } from "@/server/redemptions/contract";
import type { ChildLedgerResult, CorrectionResult, CreateCorrectionInput, CreateErrorAcknowledgmentInput, ErrorAcknowledgmentResult, HouseholdLedgerChanges, LedgerEntryView, StarAwardInput, StarAwardResult } from "@/server/star-ledger/contract";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
type Household = "/api/v1/households/{householdId}";
type Profiles = `${Household}/child-profiles`;
type Catalog = `${Household}/catalog`;
type Awards = `${Household}/star-awards`;
type Redemptions = `${Household}/redemptions`;
type Ledger = `${Profiles}/{childProfileId}/ledger`;
type BankDay = `${Household}/bank-days/{childProfileId}`;
type Corrections = `${Household}/ledger-entries/{ledgerEntryId}/corrections`;
type Acknowledgments = `${Household}/ledger-entries/{ledgerEntryId}/error-acknowledgments`;
type Contributions = `${Household}/purchase-contributions`;
type Changes = ApiResponse<`${Household}/changes`, "get", 200>["data"];

// These are the server/application's existing imports, checked against the exact
// schema selected for each published path, method and status (not just assignability).
export type ApplicationContractChecks = [
  Assert<Equal<GuardianResponse, ApiResponse<"/api/v1/guardian", "get", 200>>>,
  Assert<Equal<GuardianResponse, ApiResponse<"/api/v1/auth/session", "post", 200>>>,
  Assert<Equal<RequestCodeInput, ApiRequest<"/api/v1/auth/code", "post">>>,
  Assert<Equal<SignInInput, ApiRequest<"/api/v1/auth/session", "post">>>,
  Assert<Equal<z.infer<typeof errorResponseSchema>, ApiResponse<"/api/v1/auth/code", "post", 403>>>,
  Assert<Equal<z.infer<typeof errorResponseSchema>, ApiResponse<"/api/v1/auth/session", "post", 403>>>,
  Assert<Equal<z.infer<typeof errorResponseSchema>, ApiResponse<"/api/v1/auth/code", "post", 503>>>,
  Assert<Equal<BrowserDiagnosticResponse, ApiResponse<"/api/v1/diagnostics", "post", 202>>>,
  Assert<Equal<z.infer<typeof errorResponseSchema>, ApiResponse<"/api/v1/diagnostics", "post", 503>>>,
  Assert<Equal<ProductEventSummaryResponse, ApiResponse<`${Household}/product-events`, "get", 200>>>,
  Assert<Equal<CreateHouseholdInput, ApiRequest<"/api/v1/households", "post">>>,
  Assert<Equal<HouseholdResponse, ApiResponse<"/api/v1/households", "post", 201>>>,
  Assert<Equal<HouseholdResponse, ApiResponse<Household, "get", 200>>>,
  Assert<Equal<HouseholdResponse, ApiResponse<Household, "patch", 200>>>,
  Assert<Equal<HouseholdListResponse, ApiResponse<"/api/v1/households", "get", 200>>>,
  Assert<Equal<HouseholdView, ApiResponse<Household, "get", 200>["data"]["household"]>>,
  Assert<Equal<ChildProfileResponse, ApiResponse<Profiles, "post", 201>>>,
  Assert<Equal<ChildProfileView, ApiResponse<Profiles, "get", 200>["data"]["childProfiles"][number]>>,
  Assert<Equal<CatalogRewardResponse, ApiResponse<Catalog, "post", 201>>>,
  Assert<Equal<CatalogRewardResponse, ApiResponse<`${Catalog}/{rewardId}`, "patch", 200>>>,
  Assert<Equal<CatalogRewardView, ApiResponse<Catalog, "get", 200>["data"]["catalogRewards"][number]>>,
  Assert<Equal<CreateCatalogRewardInput, ApiRequest<Catalog, "post">>>,
  Assert<Equal<UpdateCatalogRewardInput, ApiRequest<`${Catalog}/{rewardId}`, "patch">>>,
  Assert<Equal<StarAwardInput, ApiRequest<Awards, "post">>>,
  Assert<Equal<StarAwardResult, ApiResponse<Awards, "post", 201>>>,
  Assert<Equal<ChildLedgerResult, ApiResponse<Ledger, "get", 200>>>,
  Assert<Equal<LedgerEntryView, ApiResponse<Ledger, "get", 200>["data"]["ledgerEntries"][number]>>,
  Assert<Equal<CorrectionResult, ApiResponse<Corrections, "post", 201>>>,
  Assert<Equal<CreateCorrectionInput, ApiRequest<Corrections, "post">>>,
  Assert<Equal<ErrorAcknowledgmentResult, ApiResponse<Acknowledgments, "post", 201>>>,
  Assert<Equal<CreateErrorAcknowledgmentInput, ApiRequest<Acknowledgments, "post">>>,
  Assert<Equal<CreateRedemptionInput, ApiRequest<Redemptions, "post">>>,
  Assert<Equal<FulfillRedemptionInput, ApiRequest<`${Redemptions}/{redemptionId}/fulfill`, "post">>>,
  Assert<Equal<CancelRedemptionInput, ApiRequest<`${Redemptions}/{redemptionId}/cancel`, "post">>>,
  Assert<Equal<RedemptionCommandResult, ApiResponse<Redemptions, "post", 201>>>,
  Assert<Equal<RedemptionCommandResult, ApiResponse<`${Redemptions}/{redemptionId}/fulfill`, "post", 200>>>,
  Assert<Equal<RedemptionCommandResult, ApiResponse<`${Redemptions}/{redemptionId}/cancel`, "post", 200>>>,
  Assert<Equal<RedemptionListResponse, ApiResponse<Redemptions, "get", 200>>>,
  Assert<Equal<RedemptionView, ApiResponse<Redemptions, "get", 200>["data"]["redemptions"][number]>>,
  Assert<Equal<PurchaseContributionResult, ApiResponse<Contributions, "post", 201>>>,
  Assert<Equal<CreatePurchaseContributionInput, ApiRequest<Contributions, "post">>>,
  Assert<Equal<BankDayReview, ApiResponse<BankDay, "get", 200>["data"]["bankDay"]>>,
  Assert<Equal<BankDayCompletionResult, ApiResponse<BankDay, "post", 201>>>,
  Assert<Equal<CompleteBankDayInput, ApiRequest<BankDay, "post">>>,
  Assert<Equal<OfflineCommand, ApiRequest<`${Household}/commands`, "post">["commands"][number]>>,
  Assert<Equal<SyncResponse, ApiResponse<`${Household}/commands`, "post", 200>>>,
  Assert<Equal<HouseholdLedgerChanges, Omit<Changes, "changes">>>,
];

// Negative checks must stay errors; losing a required field makes tsc fail here.
// @ts-expect-error An accepted Star Award requires a child position and attributed entry.
export const incompleteAward: ApiResponse<Awards, "post", 201> = { data: { commandId: "command" } };
// @ts-expect-error No DELETE operation exists for append-only Star Ledger History.
export type DeletedLedger = ApiResponse<Ledger, "delete", 200>;
// @ts-expect-error A fulfilled Redemption returns 200, never a fabricated 201.
export type CreatedFulfillment = ApiResponse<`${Redemptions}/{redemptionId}/fulfill`, "post", 201>;
