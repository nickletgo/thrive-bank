"use client";

import {
  cloneElement,
  type Dispatch,
  FormEvent,
  type ReactElement,
  type SetStateAction,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useClientReady } from "../use-client-ready";

import { bankDays } from "@/server/households/contract";
import { convertStarsToMinorUnits } from "@/domain/purchase-contribution";
import type { CatalogRewardView } from "@/server/catalog/contract";
import {
  childProfileResponseSchema,
  type ChildProfileView,
} from "@/server/child-profiles/contract";
import type {
  HouseholdResponse,
  HouseholdView,
} from "@/server/households/contract";
import type { RedemptionView } from "@/server/redemptions/contract";
import type { BankDayReview } from "@/server/bank-days/contract";
import type { OfflineCommand } from "@/server/offline-commands/contract";
import {
  type SubmissionOutcome,
  type TentativeAction,
  type TentativeActionContext,
  useTentativeActionQueue,
} from "./tentative-action-queue";
import { ChildProfileLifecycle, HouseholdLifecycle } from "./household-lifecycle";
import { TabLoading } from "./tab-loading";
import { trapDialogFocus } from "./dialog-focus";
import { BankDayPresetEditor, StarAwardPresets } from "./star-award-presets";

type CompleteBankDayInput = Omit<
  Extract<OfflineCommand, { type: "BANK_DAY_COMPLETE" }>["payload"],
  "childProfileId"
> & { commandId: string };

type HouseholdExperienceProps = {
  guardianId: string;
  initialCursor?: string;
  households: HouseholdView[];
  selectedHousehold?: HouseholdView;
  showSetup: boolean;
  childProfiles: ChildProfileView[];
  catalogRewards: CatalogRewardView[];
  redemptions: RedemptionView[];
  bankDayReviews?: BankDayReview[];
  selectedAction?: "award" | "redeem";
  selectedChildId?: string;
  activeTab?: "home" | "manage";
  managementPage?: "catalog" | "child-profiles";
};

type ErrorResponse = {
  error?: {
    message?: string;
  };
};

type SubmitTentativeAction = (
  envelope: OfflineCommand,
  context: TentativeActionContext,
) => Promise<SubmissionOutcome>;

export function HouseholdExperience({
  guardianId,
  initialCursor,
  households,
  selectedHousehold,
  showSetup,
  childProfiles,
  catalogRewards,
  redemptions,
  bankDayReviews = [],
  selectedAction,
  selectedChildId,
  activeTab = "home",
  managementPage,
}: HouseholdExperienceProps) {
  if (showSetup) {
    return <HouseholdSetup />;
  }

  if (!selectedHousehold) {
    return <HouseholdPicker households={households} />;
  }

  return (
    <>
      {households.length > 1 ? (
        <nav className="household-switcher" aria-label="Household">
          {households.map((household) => (
            <a
              aria-current={
                household.id === selectedHousehold.id ? "page" : undefined
              }
              href={
                managementPage
                  ? `/home/${managementPage}?household=${household.id}`
                  : `/home?household=${household.id}${activeTab === "manage" ? "&tab=manage" : ""}`
              }
              key={household.id}
            >
              {household.name}
            </a>
          ))}
        </nav>
      ) : null}
      <GuardianHomeContent
        key={selectedHousehold.id}
        guardianId={guardianId}
        initialCursor={initialCursor}
        childProfiles={childProfiles}
        catalogRewards={catalogRewards}
        redemptions={redemptions}
        bankDayReviews={bankDayReviews}
        household={selectedHousehold}
        selectedAction={selectedAction}
        selectedChildId={selectedChildId}
        activeTab={activeTab}
        managementPage={managementPage}
      />
    </>
  );
}

function GuardianHomeContent({
  guardianId,
  initialCursor,
  childProfiles,
  catalogRewards: initialCatalogRewards,
  redemptions: initialRedemptions,
  bankDayReviews,
  household,
  selectedAction,
  selectedChildId,
  activeTab,
  managementPage,
}: {
  guardianId: string;
  initialCursor?: string;
  childProfiles: ChildProfileView[];
  catalogRewards: CatalogRewardView[];
  redemptions: RedemptionView[];
  bankDayReviews: BankDayReview[];
  household: HouseholdView;
  selectedAction?: "award" | "redeem";
  selectedChildId?: string;
  activeTab: "home" | "manage";
  managementPage?: "catalog" | "child-profiles";
}) {
  const [localProfiles, setProfiles] = useState(childProfiles);
  const [localCatalogRewards, setCatalogRewards] = useState(
    initialCatalogRewards,
  );
  const [redemptions, setRedemptions] = useState(initialRedemptions);
  const [savedBankDayReviews, setSavedBankDayReviews] =
    useState(bankDayReviews);
  const [reviewRefreshIds, setReviewRefreshIds] = useState<string[]>([]);
  const [announcement, setAnnouncement] = useState("");
  const [profileAnnouncement, setProfileAnnouncement] = useState("");
  const [redeemChildId, setRedeemChildId] = useState(
    selectedAction === "redeem" ? selectedChildId : undefined,
  );
  const [bankDayChildId, setBankDayChildId] = useState<string>();
  const [bankDayRedeemChildId, setBankDayRedeemChildId] = useState<string>();
  const [resolvingRedemption, setResolvingRedemption] = useState<{
    redemption: RedemptionView;
    mode: "fulfill" | "cancel";
  }>();
  const router = useRouter();
  const profilePositionOverrides = useRef(
    new Map<
      string,
      {
        availableStars: number;
        reservedStars: number;
        bankDayStatus?: ChildProfileView["bankDayStatus"];
        archivedAt?: string | null;
        updatedAt?: string;
      }
    >(),
  );
  const applyChildPosition = useCallback(
    (position: {
      id: string;
      availableStars: number;
      reservedStars: number;
      bankDayStatus?: ChildProfileView["bankDayStatus"];
      archivedAt?: string | null;
      updatedAt?: string;
    }) => {
      const override = {
        availableStars: position.availableStars,
        reservedStars: position.reservedStars,
        ...(position.bankDayStatus
          ? { bankDayStatus: position.bankDayStatus }
          : {}),
        ...(position.archivedAt !== undefined
          ? { archivedAt: position.archivedAt }
          : {}),
        ...(position.updatedAt ? { updatedAt: position.updatedAt } : {}),
      };
      profilePositionOverrides.current.set(position.id, override);
      setProfiles((current) =>
        current.map((profile) =>
          profile.id === position.id ? { ...profile, ...override } : profile,
        ),
      );
    },
    [],
  );
  const {
    actions: tentativeActions,
    submit: submitAction,
    syncError,
    syncErrorScope,
  } = useTentativeActionQueue({
    guardianId,
    householdId: household.id,
    initialCursor,
    onAccepted: (action, result) => {
      if (action.envelope.type === "HOUSEHOLD_DELETE") return;
      if (action.envelope.type === "CHILD_PROFILE_CREATE") {
        const created = childProfileResponseSchema.safeParse(result);
        if (created.success) {
          setProfiles((current) =>
            upsertById(current, created.data.data.childProfile),
          );
        }
      }
      const position = childPosition(result);
      if (action.envelope.type === "CHILD_PROFILE_ARCHIVE") {
        const childId = action.envelope.payload.childProfileId;
        setReviewRefreshIds((current) =>
          current.filter((id) => id !== childId),
        );
        setSavedBankDayReviews((current) =>
          current.filter((review) => review.childProfile.id !== childId),
        );
      } else {
        setReviewRefreshIds((current) => [
          ...new Set([
            ...current,
            ...(position
              ? [position.id]
              : localProfiles
                  .filter((profile) => !profile.archivedAt)
                  .map((profile) => profile.id)),
          ]),
        ]);
      }
      if (position) {
        applyChildPosition({
          ...position,
          ...(isRecord(result) &&
          isRecord(result.data) &&
          isRecord(result.data.childProfile) &&
          (typeof result.data.childProfile.archivedAt === "string" ||
            result.data.childProfile.archivedAt === null)
            ? {
                archivedAt: result.data.childProfile.archivedAt,
                ...(typeof result.data.childProfile.updatedAt === "string"
                  ? { updatedAt: result.data.childProfile.updatedAt }
                  : {}),
              }
            : {}),
          ...(action.envelope.type === "BANK_DAY_COMPLETE"
            ? { bankDayStatus: "NOT_DUE" as const }
            : {}),
        });
      }
      const acceptedReward = catalogRewardFromResult(result);
      if (acceptedReward) {
        setCatalogRewards((current) => upsertById(current, acceptedReward));
      }
      const acceptedRedemption = redemptionFromResult(result);
      if (acceptedRedemption) {
        setRedemptions((current) => upsertById(current, acceptedRedemption));
      }
      if (action.envelope.type === "STAR_AWARD") {
        setAnnouncement(
          `${action.envelope.payload.amount} Stars awarded to ${action.context.childDisplayName ?? "Child Profile"}.`,
        );
      } else if (action.envelope.type === "PURCHASE_CONTRIBUTION") {
        setAnnouncement(
          `${action.envelope.payload.starAmount} Stars contributed toward ${action.envelope.payload.itemDescription} for ${action.context.childDisplayName ?? "Child Profile"}.`,
        );
      } else if (action.envelope.type === "BANK_DAY_COMPLETE") {
        setAnnouncement(
          `Bank Day completed for ${action.context.childDisplayName ?? "Child Profile"}.`,
        );
      } else if (
        action.envelope.type === "CHILD_PROFILE_ARCHIVE" ||
        action.envelope.type === "CHILD_PROFILE_RESTORE"
      ) {
        setProfileAnnouncement(
          `${action.context.childDisplayName} ${
            action.envelope.type === "CHILD_PROFILE_ARCHIVE"
              ? "archived"
              : "restored"
          }.`,
        );
      }
    },
    onChanges: () => router.refresh(),
    onRejected: (action) => {
      if (action.envelope.type === "CHILD_PROFILE_CREATE") {
        setProfiles((current) =>
          current.filter((profile) => profile.id !== action.envelope.commandId),
        );
      } else if (action.envelope.type === "CATALOG_REWARD_CREATE") {
        setCatalogRewards((current) =>
          current.filter((reward) => reward.id !== action.envelope.commandId),
        );
      }
    },
  });

  const { profiles, catalogRewards } = useMemo(() => {
    let profiles = localProfiles;
    let catalogRewards = localCatalogRewards;
    for (const action of tentativeActions) {
      if (action.status !== "TENTATIVE") continue;
      const { envelope, createdAt } = action;
      if (
        envelope.type === "CHILD_PROFILE_CREATE" &&
        !profiles.some((profile) => profile.id === envelope.commandId)
      ) {
        profiles = [
          ...profiles,
          {
            id: envelope.commandId,
            displayName: envelope.payload.displayName,
            availableStars: 0,
            reservedStars: 0,
            bankDayStatus: "NOT_DUE",
            archivedAt: null,
            createdAt,
            updatedAt: createdAt,
          },
        ];
      }
      if (
        envelope.type === "CATALOG_REWARD_CREATE" &&
        !catalogRewards.some((reward) => reward.id === envelope.commandId)
      ) {
        catalogRewards = [
          ...catalogRewards,
          {
            id: envelope.commandId,
            name: envelope.payload.name,
            currentPrice: envelope.payload.price,
            status: "ACTIVE",
            upcomingChange: null,
            createdAt,
            updatedAt: createdAt,
          },
        ];
      }
    }
    return { profiles, catalogRewards };
  }, [localProfiles, localCatalogRewards, tentativeActions]);

  useEffect(
    () => queueMicrotask(() => setSavedBankDayReviews(bankDayReviews)),
    [bankDayReviews],
  );
  useEffect(() => {
    if (reviewRefreshIds.length === 0) {
      return;
    }
    let active = true;
    const refresh = async () => {
      try {
        const results = await Promise.allSettled(
          reviewRefreshIds.map(async (childId) => {
            const response = await fetch(
              `/api/v1/households/${household.id}/bank-days/${childId}`,
            );
            if (!response.ok) {
              throw new Error(
                "The Bank Day review cache could not be refreshed.",
              );
            }
            return (
              (await response.json()) as { data: { bankDay: BankDayReview } }
            ).data.bankDay;
          }),
        );
        if (!active) {
          return;
        }
        const reviews = results.flatMap((result) => {
          if (result.status === "fulfilled") return [result.value];
          if (!(result.reason instanceof TypeError)) {
            console.error(
              "Bank Day review cache refresh failed.",
              result.reason,
            );
          }
          return [];
        });
        setSavedBankDayReviews((current) => {
          const byChild = new Map(
            current.map((review) => [review.childProfile.id, review]),
          );
          reviews.forEach((review) =>
            byChild.set(review.childProfile.id, review),
          );
          return [...byChild.values()];
        });
        setProfiles((current) =>
          current.map((profile) => {
            const review = reviews.find(
              (item) => item.childProfile.id === profile.id,
            );
            return review
              ? { ...profile, bankDayStatus: review.status }
              : profile;
          }),
        );
      } catch (error) {
        if (active && !(error instanceof TypeError)) {
          console.error("Bank Day review cache refresh failed.", error);
        }
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void refresh();
      }
    };
    void refresh();
    window.addEventListener("online", refresh);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      active = false;
      window.removeEventListener("online", refresh);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [household.id, reviewRefreshIds]);

  useEffect(() => {
    queueMicrotask(() =>
      setReviewRefreshIds((current) =>
        current.filter(
          (id) =>
            !childProfiles.some(
              (profile) => profile.id === id && profile.archivedAt,
            ),
        ),
      ),
    );
    queueMicrotask(() =>
      setProfiles((current) => {
        const currentById = new Map(
          current.map((profile) => [profile.id, profile]),
        );
        const incomingIds = new Set(childProfiles.map((profile) => profile.id));
        const merged = childProfiles.map((profile) => {
          const expected = profilePositionOverrides.current.get(profile.id);
          if (!expected) {
            return profile;
          }
          if (expected.updatedAt && profile.updatedAt >= expected.updatedAt) {
            profilePositionOverrides.current.delete(profile.id);
            return profile;
          }
          if (
            profile.availableStars === expected.availableStars &&
            profile.reservedStars === expected.reservedStars &&
            (!expected.bankDayStatus ||
              profile.bankDayStatus === expected.bankDayStatus) &&
            (expected.archivedAt === undefined ||
              profile.archivedAt === expected.archivedAt)
          ) {
            profilePositionOverrides.current.delete(profile.id);
            return profile;
          }
          return currentById.get(profile.id) ?? profile;
        });
        return [
          ...merged,
          ...current.filter((profile) => !incomingIds.has(profile.id)),
        ];
      }),
    );
  }, [childProfiles]);
  useEffect(
    () =>
      queueMicrotask(() =>
        setCatalogRewards((current) => {
          const incomingIds = new Set(
            initialCatalogRewards.map((reward) => reward.id),
          );
          return [
            ...initialCatalogRewards,
            ...current.filter((reward) => !incomingIds.has(reward.id)),
          ];
        }),
      ),
    [initialCatalogRewards],
  );
  useEffect(
    () => queueMicrotask(() => setRedemptions(initialRedemptions)),
    [initialRedemptions],
  );

  const activeProfiles = profiles.filter((profile) => !profile.archivedAt);
  const selectedChild = activeProfiles.find(
    (profile) => profile.id === selectedChildId,
  );
  const redeemChild = activeProfiles.find(
    (profile) => profile.id === redeemChildId,
  );
  const pendingRedemptions = redemptions.filter(
    (redemption) => redemption.status === "PENDING",
  );
  const dueProfiles = activeProfiles.filter(
    (profile) => profile.bankDayStatus !== "NOT_DUE",
  );
  const bankDayChild = activeProfiles.find(
    (profile) => profile.id === bankDayChildId,
  );
  const isManage = activeTab === "manage" && !managementPage;
  const isChildProfiles = managementPage === "child-profiles";
  const statusActions = tentativeActions.filter(
    (action) =>
      isChildProfiles
        ? action.envelope.type === "CHILD_PROFILE_CREATE" ||
          action.envelope.type === "CHILD_PROFILE_ARCHIVE" ||
          action.envelope.type === "CHILD_PROFILE_RESTORE"
        : action.envelope.type !== "STAR_AWARD" ||
          !activeProfiles.some(
            (profile) => profile.id === action.context.childProfileId,
          ),
  );
  const statusAnnouncement = isChildProfiles
    ? profileAnnouncement
    : announcement || profileAnnouncement;
  const statusError = !isChildProfiles || syncErrorScope === "queue"
    ? syncError
    : syncErrorScope === "sync" && statusActions.some((action) => action.status === "TENTATIVE")
      ? "Tentative Actions could not be synchronized."
      : undefined;

  const completeBankDay = useCallback(
    async (childProfileId: string, command: CompleteBankDayInput) => {
      const { commandId, ...payload } = command;
      const childDisplayName =
        localProfiles.find((profile) => profile.id === childProfileId)
          ?.displayName ?? "Child Profile";
      const outcome = await submitAction(
        {
          commandId,
          type: "BANK_DAY_COMPLETE",
          causalPredecessorIds: [],
          payload: { childProfileId, ...payload },
        },
        {
          label: `Complete Bank Day for ${childDisplayName}`,
          childProfileId,
          childDisplayName,
          causalDependencies: {
            requires: [{ type: "CHILD_PROFILE", id: childProfileId }],
          },
        },
      );
      if (outcome.status === "REJECTED") {
        throw new Error(outcome.error.message);
      }
      setBankDayChildId(undefined);
      setBankDayRedeemChildId(undefined);
    },
    [localProfiles, submitAction],
  );

  return (
    <>
      {isManage ? (
        <nav aria-label="Management" className="management-links">
          <Link
            className="secondary-button"
            href={`/home/catalog?household=${household.id}`}
          >
            Catalog
            <TabLoading destination="Catalog" current={false} />
          </Link>
          <Link
            className="secondary-button"
            href={`/home/child-profiles?household=${household.id}`}
          >
            Child Profiles
            <TabLoading destination="Child Profiles" current={false} />
          </Link>
        </nav>
      ) : null}
      {isManage || statusActions.length > 0 || statusError || statusAnnouncement ? (
        <section
          className={isManage ? "attention-area" : "home-status"}
          aria-labelledby={isManage ? "attention-title" : undefined}
        >
          {isManage ? (
            <>
              <p className="eyebrow">Priority</p>
              <h2 id="attention-title">Needs your attention</h2>
              {pendingRedemptions.length === 0 && dueProfiles.length === 0 ? (
                <p>No overdue Bank Days or pending Redemptions.</p>
              ) : (
                <div className="pending-redemption-list">
                  {dueProfiles.map((profile) => (
                    <article
                      aria-label={`Bank Day ${profile.bankDayStatus === "OVERDUE" ? "overdue" : "due"} for ${profile.displayName}`}
                      className="bank-day-reminder"
                      key={profile.id}
                    >
                      <div>
                        <p className="promise-title">
                          Bank Day{" "}
                          {profile.bankDayStatus === "OVERDUE"
                            ? "overdue"
                            : "due"}
                        </p>
                        <p className="promise-meta">{profile.displayName}</p>
                      </div>
                      <button
                        className="primary-button"
                        onClick={() => setBankDayChildId(profile.id)}
                        type="button"
                      >
                        Review {profile.displayName}
                      </button>
                    </article>
                  ))}
                  {pendingRedemptions.map((redemption) => (
                    <article
                      aria-label={`${redemption.rewardName} pending Redemption for ${redemption.childDisplayName}`}
                      className="promise"
                      key={redemption.id}
                    >
                      <div className="promise-row">
                        <div>
                          <p className="promise-title">
                            {redemption.rewardName}
                          </p>
                          <p className="promise-meta">
                            {redemption.childDisplayName}
                          </p>
                        </div>
                        <span className="promise-amount">
                          {redemption.price} Stars
                        </span>
                      </div>
                      <div className="promise-actions">
                        <button
                          className="primary-button"
                          onClick={() =>
                            setResolvingRedemption({
                              redemption,
                              mode: "fulfill",
                            })
                          }
                          type="button"
                        >
                          Mark fulfilled
                        </button>
                        <button
                          className="secondary-button"
                          onClick={() =>
                            setResolvingRedemption({
                              redemption,
                              mode: "cancel",
                            })
                          }
                          type="button"
                        >
                          Cancel
                        </button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          ) : null}
          <TentativeActionStatus actions={statusActions} />
          {statusError ? (
            <p className="form-error" role="alert">
              {statusError}
            </p>
          ) : null}
          {statusAnnouncement ? (
            <p className="award-announcement" role="status">
              {statusAnnouncement}
            </p>
          ) : null}
        </section>
      ) : null}

      {selectedChild && selectedAction ? (
        <section
          className={isManage ? "action-context" : "visually-hidden"}
          role="status"
        >
          <p className="eyebrow">Selected Child Profile</p>
          <strong>
            {selectedAction === "award" ? "Award stars" : "Redeem"} for{" "}
            {selectedChild.displayName}
          </strong>
          <p>{selectedChild.displayName} is selected.</p>
        </section>
      ) : null}

      {activeTab === "home" ? (
        <HomeChildCards
          profiles={activeProfiles}
          householdId={household.id}
          awardWarningThreshold={household.awardWarningThreshold}
          selectedChildId={
            selectedAction === "award" ? selectedChildId : undefined
          }
          onRedeemClick={setRedeemChildId}
          submitAction={submitAction}
          tentativeActions={tentativeActions}
          onPositionAccepted={applyChildPosition}
          key={household.id}
        />
      ) : null}
      {managementPage === "catalog" ? (
        <Catalog
          rewards={catalogRewards}
          setRewards={setCatalogRewards}
          submitAction={submitAction}
          tentativeActions={tentativeActions}
          timeZone={household.timeZone}
        />
      ) : null}
      {isChildProfiles ? (
        <ChildProfileLifecycle
          profiles={profiles}
          actions={statusActions}
          submitAction={submitAction}
        >
          <ChildProfileCreation
            setProfiles={setProfiles}
            submitAction={submitAction}
          />
        </ChildProfileLifecycle>
      ) : null}
      {isManage ? (
        <>
          <HouseholdSummary household={household} />
          <HouseholdLifecycle
            household={household}
            actions={tentativeActions}
            submitAction={submitAction}
          />
        </>
      ) : null}

      {redeemChild ? (
        <RedemptionSheet
          catalogRewards={catalogRewards}
          child={redeemChild}
          completesBankDay={bankDayRedeemChildId === redeemChild.id}
          household={household}
          onContributionAccepted={() => setRedeemChildId(undefined)}
          onAccepted={({ childProfileId, redemptionId }) => {
            setRedeemChildId(undefined);
            if (bankDayRedeemChildId === childProfileId) {
              void completeBankDay(childProfileId, {
                commandId: crypto.randomUUID(),
                choice: "REDEEM",
                redemptionId,
                acknowledgments: acknowledgedBankDaySections(),
              });
            }
          }}
          onClose={() => {
            setRedeemChildId(undefined);
            setBankDayRedeemChildId(undefined);
          }}
          onTentative={(redemptionCommandId) => {
            setRedeemChildId(undefined);
            if (bankDayRedeemChildId) {
              void submitAction(
                {
                  commandId: crypto.randomUUID(),
                  type: "BANK_DAY_COMPLETE",
                  causalPredecessorIds: [redemptionCommandId],
                  payload: {
                    childProfileId: bankDayRedeemChildId,
                    choice: "REDEEM",
                    redemptionCommandId,
                    acknowledgments: acknowledgedBankDaySections(),
                  },
                },
                {
                  label: `Complete Bank Day for ${redeemChild.displayName}`,
                  childProfileId: bankDayRedeemChildId,
                  childDisplayName: redeemChild.displayName,
                  causalDependencies: {
                    requires: [
                      {
                        type: "CHILD_PROFILE",
                        id: bankDayRedeemChildId,
                      },
                    ],
                  },
                },
              );
              setBankDayChildId(undefined);
              setBankDayRedeemChildId(undefined);
            }
          }}
          submitAction={submitAction}
        />
      ) : null}

      {bankDayChild && !redeemChild ? (
        <BankDaySheet
          child={bankDayChild}
          householdId={household.id}
          savedReview={savedBankDayReviews.find(
            (review) => review.childProfile.id === bankDayChild.id,
          )}
          onClose={() => {
            setBankDayChildId(undefined);
            setBankDayRedeemChildId(undefined);
          }}
          onKeep={(command) => completeBankDay(bankDayChild.id, command)}
          onRedeem={() => {
            setBankDayRedeemChildId(bankDayChild.id);
            setRedeemChildId(bankDayChild.id);
          }}
        />
      ) : null}

      {resolvingRedemption?.mode === "fulfill" ? (
        <FulfillRedemptionSheet
          onAccepted={() => setResolvingRedemption(undefined)}
          onClose={() => setResolvingRedemption(undefined)}
          onTentative={() => setResolvingRedemption(undefined)}
          redemption={resolvingRedemption.redemption}
          submitAction={submitAction}
        />
      ) : null}

      {resolvingRedemption?.mode === "cancel" ? (
        <CancelRedemptionSheet
          onAccepted={() => setResolvingRedemption(undefined)}
          onClose={() => setResolvingRedemption(undefined)}
          onTentative={() => setResolvingRedemption(undefined)}
          redemption={resolvingRedemption.redemption}
          submitAction={submitAction}
        />
      ) : null}
    </>
  );
}

function BankDaySheet({
  child,
  householdId,
  savedReview,
  onClose,
  onKeep,
  onRedeem,
}: {
  child: ChildProfileView;
  householdId: string;
  savedReview?: BankDayReview;
  onClose: () => void;
  onKeep: (command: CompleteBankDayInput) => Promise<void>;
  onRedeem: () => void;
}) {
  const [review, setReview] = useState<BankDayReview>();
  const [reviewAttempt, setReviewAttempt] = useState(0);
  const [usingSavedReview, setUsingSavedReview] = useState(false);
  const [acknowledgments, setAcknowledgments] = useState({
    starAwards: false,
    pendingRedemptions: false,
    availableAndReservedStars: false,
    upcomingCatalogChanges: false,
  });
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const allReviewed = Object.values(acknowledgments).every(Boolean);

  useEffect(() => {
    closeButton.current?.focus();
    let active = true;
    void fetch(`/api/v1/households/${householdId}/bank-days/${child.id}`)
      .then(async (response) => {
        if (!active) {
          return;
        }
        if (!response.ok) {
          const result = (await response.json()) as ErrorResponse;
          if (active) {
            setError(result.error?.message ?? "Bank Day could not be loaded.");
          }
          return;
        }
        const result = (await response.json()) as {
          data: { bankDay: BankDayReview };
        };
        if (active) {
          setReview(result.data.bankDay);
          setUsingSavedReview(false);
        }
      })
      .catch((error: unknown) => {
        if (!active) {
          return;
        }
        if (error instanceof TypeError) {
          if (savedReview) {
            setReview(savedReview);
            setUsingSavedReview(true);
            return;
          }
          setError(
            "Bank Day review needs a connection. Reconnect and try again.",
          );
          return;
        }
        if (
          error instanceof SyntaxError ||
          (error instanceof DOMException && error.name === "SyntaxError")
        ) {
          setError("Bank Day review could not be read. Try again.");
          return;
        }
        throw error;
      });
    return () => {
      active = false;
    };
  }, [child.id, householdId, reviewAttempt, savedReview]);

  function acknowledgment(key: keyof typeof acknowledgments, label: string) {
    return (
      <label className="bank-day-acknowledgment">
        <input
          checked={acknowledgments[key]}
          onChange={(event) =>
            setAcknowledgments((current) => ({
              ...current,
              [key]: event.target.checked,
            }))
          }
          type="checkbox"
        />
        <span>{label}</span>
      </label>
    );
  }

  async function keepStars() {
    setError("");
    setSubmitting(true);
    try {
      await onKeep({
        commandId: crypto.randomUUID(),
        choice: "KEEP",
        acknowledgments: acknowledgedBankDaySections(),
      });
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : "Bank Day could not be completed.",
      );
      setSubmitting(false);
    }
  }

  return (
    <div className="sheet-backdrop">
      <section
        aria-labelledby="bank-day-title"
        aria-modal="true"
        className="award-sheet bank-day-sheet"
        onKeyDown={(event) => trapDialogFocus(event, onClose)}
        role="dialog"
      >
        <div className="sheet-heading">
          <div>
            <p className="eyebrow">
              {child.bankDayStatus === "OVERDUE"
                ? "Catch-up Bank Day"
                : "Bank Day"}
            </p>
            <h2 id="bank-day-title">Bank Day for {child.displayName}</h2>
          </div>
          <button
            className="text-button"
            onClick={onClose}
            ref={closeButton}
            type="button"
          >
            Close
          </button>
        </div>

        {!review && !error ? (
          <p className="bank-day-loading">Loading review…</p>
        ) : null}
        {usingSavedReview ? (
          <p className="offline-notice" role="status">
            Offline review. Uses the last saved Household view.
          </p>
        ) : null}
        {review ? (
          <div className="bank-day-review-sections">
            <section>
              <h3>Stars earned</h3>
              {review.starAwards.length ? (
                <ul>
                  {review.starAwards.map((award) => (
                    <li key={award.id}>
                      <strong>+{award.amount} Stars</strong> — {award.note}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No Star Awards in this review period.</p>
              )}
              {acknowledgment("starAwards", "We reviewed Stars earned.")}
            </section>

            {!usingSavedReview ? (
              <BankDayPresetEditor
                key={`${householdId}:${child.id}`}
                householdId={householdId}
                childProfileId={child.id}
              />
            ) : null}

            <section>
              <h3>Pending Redemptions</h3>
              {review.pendingRedemptions.length ? (
                <ul>
                  {review.pendingRedemptions.map((redemption) => (
                    <li key={redemption.id}>
                      <strong>{redemption.rewardName}</strong> —{" "}
                      {redemption.price} Reserved Stars
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No pending Redemptions.</p>
              )}
              {acknowledgment(
                "pendingRedemptions",
                "We reviewed pending Redemptions.",
              )}
            </section>

            <section>
              <h3>Current Stars</h3>
              <dl className="bank-day-balances">
                <div>
                  <dt>Available</dt>
                  <dd>{review.childProfile.availableStars} Stars</dd>
                </div>
                <div>
                  <dt>Reserved</dt>
                  <dd>{review.childProfile.reservedStars} Stars</dd>
                </div>
              </dl>
              {acknowledgment(
                "availableAndReservedStars",
                "We reviewed Available and Reserved Stars.",
              )}
            </section>

            <section>
              <h3>Upcoming Catalog changes</h3>
              {review.upcomingCatalogChanges.length ? (
                <ul>
                  {review.upcomingCatalogChanges.map((change) => (
                    <li key={change.rewardId}>
                      <strong>{change.rewardName}</strong> —{" "}
                      {change.type === "REMOVAL"
                        ? "removal scheduled"
                        : `price changes to ${change.price} Stars`}
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No upcoming Catalog changes.</p>
              )}
              {acknowledgment(
                "upcomingCatalogChanges",
                "We reviewed upcoming Catalog changes.",
              )}
            </section>

            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
            <fieldset className="bank-day-choice">
              <legend>Record {child.displayName}&apos;s choice</legend>
              <button
                className="primary-button"
                disabled={!allReviewed || submitting}
                onClick={() => void keepStars()}
                type="button"
              >
                Keep Stars
              </button>
              <button
                className="secondary-button"
                disabled={!allReviewed || submitting}
                onClick={onRedeem}
                type="button"
              >
                Redeem
              </button>
            </fieldset>
          </div>
        ) : null}
        {!review && error ? (
          <>
            <p className="form-error" role="alert">
              {error}
            </p>
            <button
              className="secondary-button"
              onClick={() => {
                setError("");
                setReviewAttempt((attempt) => attempt + 1);
              }}
              type="button"
            >
              Retry review
            </button>
          </>
        ) : null}
      </section>
    </div>
  );
}

function acknowledgedBankDaySections() {
  return {
    starAwards: true,
    pendingRedemptions: true,
    availableAndReservedStars: true,
    upcomingCatalogChanges: true,
  } as const;
}

function ChildProfileCreation({
  setProfiles,
  submitAction,
}: {
  setProfiles: Dispatch<SetStateAction<ChildProfileView[]>>;
  submitAction: SubmitTentativeAction;
}) {
  const [displayName, setDisplayName] = useState("");
  const ready = useClientReady();
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);

    const normalizedName = displayName.trim().replaceAll(/\s+/gu, " ");
    const commandId = crypto.randomUUID();
    const now = new Date().toISOString();
    setProfiles((current) => [
      ...current,
      {
        id: commandId,
        displayName: normalizedName,
        availableStars: 0,
        reservedStars: 0,
        bankDayStatus: "NOT_DUE",
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    const outcome = await submitAction(
      {
        commandId,
        type: "CHILD_PROFILE_CREATE",
        causalPredecessorIds: [],
        payload: { displayName: normalizedName },
      },
      {
        label: `Create Child Profile ${normalizedName}`,
        causalDependencies: {
          produces: { type: "CHILD_PROFILE", id: commandId },
        },
      },
    );
    if (outcome.status === "REJECTED") {
      setProfiles((current) =>
        current.filter((profile) => profile.id !== commandId),
      );
      setError(outcome.error.message);
      setSubmitting(false);
      return;
    }
    setDisplayName("");
    setSubmitting(false);
  }

  return (
    <form className="child-profile-form" onSubmit={submit}>
      <Field
        help="Names ignore extra spaces and letter case."
        label="Child display name"
      >
        <input
          autoComplete="off"
          disabled={submitting}
          maxLength={80}
          onChange={(event) => setDisplayName(event.target.value)}
          required
          value={displayName}
        />
      </Field>
      {error ? <p className="form-error" role="alert">{error}</p> : null}
      <button
        className="primary-button"
        disabled={!ready || submitting}
        type="submit"
      >
        {submitting
          ? "Creating Child Profile…"
          : displayName.trim()
            ? `Create ${displayName.trim()} Child Profile`
            : "Create Child Profile"}
      </button>
    </form>
  );
}

function HomeChildCards({
  profiles,
  householdId,
  awardWarningThreshold,
  selectedChildId,
  onRedeemClick,
  submitAction,
  tentativeActions,
  onPositionAccepted,
}: {
  profiles: ChildProfileView[];
  householdId: string;
  awardWarningThreshold: number;
  selectedChildId?: string;
  onRedeemClick: (childId: string) => void;
  submitAction: SubmitTentativeAction;
  tentativeActions: TentativeAction[];
  onPositionAccepted: (position: {
    id: string;
    availableStars: number;
    reservedStars: number;
  }) => void;
}) {
  const ready = useClientReady();
  const [awardChildId, setAwardChildId] = useState(selectedChildId);
  const awardTrigger = useRef<HTMLAnchorElement>(null);
  const awardChild = profiles.find((profile) => profile.id === awardChildId);

  function closeAward() {
    const trigger = awardTrigger.current;
    setAwardChildId(undefined);
    queueMicrotask(() => trigger?.focus());
  }

  return (
    <section className="child-profiles" aria-label="Child Profiles">
      {profiles.length > 0 ? (
        <div className="child-card-list">
          {profiles.map((profile) => {
            const profileAction = tentativeActions.find(
              (action) =>
                action.envelope.type === "CHILD_PROFILE_CREATE" &&
                action.envelope.commandId === profile.id,
            );
            return (
              <article
                aria-label={`${profile.displayName} Child Profile`}
                className={`child-card${profileAction ? " tentative-card" : ""}`}
                key={profile.id}
              >
                <div className="child-card-heading">
                  <div>
                    <h2>{profile.displayName}</h2>
                    {profileAction ? (
                      <p className="tentative-label">
                        {profileAction.status === "TENTATIVE"
                          ? "Tentative Child Profile"
                          : "Rejected Child Profile"}
                      </p>
                    ) : null}
                  </div>
                  <div className="available-stars">
                    <span>Available Stars</span>
                    <strong>{profile.availableStars} Stars</strong>
                  </div>
                </div>
                {profile.reservedStars > 0 ? (
                  <p className="reserved-stars">
                    Reserved Stars: {profile.reservedStars}
                  </p>
                ) : null}
                <div className="child-actions">
                  <a
                    aria-disabled={!ready}
                    className="primary-button"
                    href={ready ? childActionHref(householdId, profile.id, "award") : undefined}
                    ref={profile.id === awardChildId ? awardTrigger : undefined}
                    role="link"
                    onClick={(event) => {
                      event.preventDefault();
                      if (ready) setAwardChildId(profile.id);
                    }}
                  >
                    Award stars
                  </a>
                  <a
                    aria-disabled={!ready}
                    className="secondary-link"
                    href={ready ? childActionHref(householdId, profile.id, "redeem") : undefined}
                    role="link"
                    onClick={(event) => {
                      event.preventDefault();
                      if (ready) onRedeemClick(profile.id);
                    }}
                  >
                    Redeem
                  </a>
                </div>
                <TentativeStarStatus
                  actions={tentativeActions.filter(
                    (action) =>
                      action.envelope.type === "STAR_AWARD" &&
                      action.context.childProfileId === profile.id,
                  )}
                />
              </article>
            );
          })}
        </div>
      ) : (
        <p className="empty-child-profiles">
          No active Child Profiles.
          <Link
            className="secondary-link"
            href={`/home/child-profiles?household=${householdId}`}
          >
            Manage Child Profiles
            <TabLoading destination="Child Profiles" current={false} />
          </Link>
        </p>
      )}

      {awardChild ? (
        <StarAwardSheet
          child={awardChild}
          allowPresets={!tentativeActions.some(
            (action) =>
              action.envelope.type === "CHILD_PROFILE_CREATE" &&
              action.envelope.commandId === awardChild.id,
          )}
          householdId={householdId}
          onAccepted={(position) => {
            onPositionAccepted(position);
            closeAward();
          }}
          onClose={closeAward}
          onTentative={closeAward}
          submitAction={submitAction}
          warningThreshold={awardWarningThreshold}
        />
      ) : null}
    </section>
  );
}

function StarAwardSheet({
  child,
  allowPresets,
  householdId,
  warningThreshold,
  onAccepted,
  onClose,
  onTentative,
  submitAction,
}: {
  child: ChildProfileView;
  allowPresets: boolean;
  householdId: string;
  warningThreshold: number;
  onAccepted: (position: {
    id: string;
    availableStars: number;
    reservedStars: number;
    awardAmount: number;
  }) => void;
  onClose: () => void;
  onTentative: () => void;
  submitAction: SubmitTentativeAction;
}) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [recentNotes, setRecentNotes] = useState<string[]>([]);
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const amountInput = useRef<HTMLInputElement>(null);
  const draftRevision = useRef(0);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const amountNumber = Number(amount);
  const valid =
    Number.isInteger(amountNumber) &&
    amountNumber > 0 &&
    note.trim().length > 0;

  function editDraft({ amount, note }: { amount?: string; note?: string }) {
    draftRevision.current += 1;
    if (amount !== undefined) setAmount(amount);
    if (note !== undefined) setNote(note);
  }

  useEffect(() => {
    let active = true;
    void fetch(
      `/api/v1/households/${householdId}/child-profiles/${child.id}/ledger`,
    )
      .then(async (response) => {
        if (!response.ok) {
          return;
        }
        const result = (await response.json()) as {
          data: { recentAwardNotes: string[] };
        };
        if (active) {
          setRecentNotes(result.data.recentAwardNotes);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [child.id, householdId]);

  useEffect(() => {
    if (reviewing) {
      queueMicrotask(() => confirmButton.current?.focus());
    } else {
      queueMicrotask(() => amountInput.current?.focus());
    }
  }, [reviewing]);

  async function submitAward(acknowledged: boolean) {
    if (!valid) {
      setError("Enter a positive whole-star amount and a short note.");
      return;
    }
    const normalizedNote = note.trim().replaceAll(/\s+/gu, " ");
    const commandId = crypto.randomUUID();
    const payload = {
      childProfileId: child.id,
      amount: amountNumber,
      note: normalizedNote,
      ...(acknowledged
        ? {
            thresholdAcknowledgment: {
              childProfileId: child.id,
              amount: amountNumber,
              note: normalizedNote,
            },
          }
        : {}),
    };

    setError("");
    setSubmitting(true);
    const outcome = await submitAction(
      {
        commandId,
        type: "STAR_AWARD",
        causalPredecessorIds: [],
        payload,
      },
      {
        label: `Award ${amountNumber} Stars to ${child.displayName}: ${normalizedNote}`,
        childProfileId: child.id,
        childDisplayName: child.displayName,
        tentativeStars: amountNumber,
        causalDependencies: {
          requires: [{ type: "CHILD_PROFILE", id: child.id }],
        },
      },
    );
    if (outcome.status === "REJECTED") {
      setError(outcome.error.message);
      setSubmitting(false);
      return;
    }
    if (outcome.status === "TENTATIVE") {
      onTentative();
      return;
    }
    const acceptedPosition = childPosition(outcome.result);
    onAccepted({
      id: acceptedPosition?.id ?? child.id,
      availableStars:
        acceptedPosition?.availableStars ?? child.availableStars + amountNumber,
      reservedStars: acceptedPosition?.reservedStars ?? child.reservedStars,
      awardAmount: amountNumber,
    });
  }

  function beginSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid) {
      setError("Enter a positive whole-star amount and a short note.");
      return;
    }
    if (amountNumber >= warningThreshold) {
      setReviewing(true);
      return;
    }
    void submitAward(false);
  }

  return (
    <div className="sheet-backdrop">
      {!reviewing ? (
        <section
          aria-labelledby="award-sheet-title"
          aria-modal="true"
          className="award-sheet"
          onKeyDown={(event) => trapDialogFocus(event, onClose)}
          role="dialog"
        >
          <p className="visually-hidden" role="status">
            Award stars for {child.displayName}
          </p>
          <div className="sheet-heading">
            <div>
              <p className="eyebrow">Star Award</p>
              <h2 id="award-sheet-title">Award stars to {child.displayName}</h2>
            </div>
            <button
              aria-label="Close Star Award"
              className="text-button"
              onClick={onClose}
              type="button"
            >
              Close
            </button>
          </div>

          {allowPresets ? (
            <StarAwardPresets
              key={`${householdId}:${child.id}`}
              householdId={householdId}
              childProfileId={child.id}
              draftRevision={draftRevision}
              onSelect={({ amount, note }) => {
                setAmount(String(amount));
                setNote(note);
              }}
            />
          ) : null}
          <form className="award-form" onSubmit={beginSubmit}>
            <Field label="Star amount">
              <input
                autoFocus
                inputMode="numeric"
                min="1"
                onChange={(event) => editDraft({ amount: event.target.value })}
                ref={amountInput}
                required
                step="1"
                type="number"
                value={amount}
              />
            </Field>
            <Field label="Short note">
              <input
                maxLength={120}
                onChange={(event) => editDraft({ note: event.target.value })}
                required
                value={note}
              />
            </Field>
            {recentNotes.length > 0 ? (
              <div className="recent-notes">
                <span>Recent notes</span>
                <div>
                  {recentNotes.map((recentNote) => (
                    <button
                      className="note-shortcut"
                      key={recentNote}
                      onClick={() => editDraft({ note: recentNote })}
                      type="button"
                    >
                      {recentNote}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
            <button
              className="primary-button"
              disabled={submitting || !valid}
              type="submit"
            >
              {amountNumber >= warningThreshold
                ? `Review ${amount || 0}-star award`
                : `Award ${amount || 0} Stars`}
            </button>
          </form>
        </section>
      ) : (
        <section
          aria-labelledby="award-review-title"
          aria-modal="true"
          className="award-review"
          onKeyDown={(event) =>
            trapDialogFocus(event, () => setReviewing(false))
          }
          role="alertdialog"
        >
          <p className="eyebrow">Extra review</p>
          <h2 id="award-review-title">
            Review {amountNumber}-star award for {child.displayName}
          </h2>
          <dl>
            <div>
              <dt>Child Profile</dt>
              <dd>{child.displayName}</dd>
            </div>
            <div>
              <dt>Stars</dt>
              <dd>{amountNumber}</dd>
            </div>
            <div>
              <dt>Note</dt>
              <dd>{note.trim()}</dd>
            </div>
          </dl>
          <div className="review-actions">
            <button
              className="secondary-button"
              onClick={() => setReviewing(false)}
              type="button"
            >
              Go back
            </button>
            <button
              className="primary-button"
              disabled={submitting}
              onClick={() => void submitAward(true)}
              ref={confirmButton}
              type="button"
            >
              Confirm {amountNumber}-star award
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function TentativeStarStatus({
  actions,
}: {
  actions: TentativeAction[];
}) {
  if (actions.length === 0) {
    return null;
  }
  const tentativeStars = actions
    .filter((action) => action.status === "TENTATIVE")
    .reduce((total, action) => total + (action.context.tentativeStars ?? 0), 0);

  return (
    <div className="tentative-actions" aria-live="polite">
      {tentativeStars > 0 ? (
        <strong>Tentative Stars: {tentativeStars}</strong>
      ) : null}
      {actions.map((action) => (
        <p
          className={
            action.status === "REJECTED" ? "tentative-rejected" : undefined
          }
          key={action.envelope.commandId}
        >
          {action.envelope.type === "STAR_AWARD"
            ? action.envelope.payload.note
            : action.context.label}{" "}
          —{" "}
          {action.status === "TENTATIVE"
            ? "Tentative"
            : `Rejected: ${action.rejection?.message ?? "The server rejected this Tentative Action."}`}
        </p>
      ))}
    </div>
  );
}

function TentativeActionStatus({ actions }: { actions: TentativeAction[] }) {
  if (actions.length === 0) {
    return null;
  }
  return (
    <div
      aria-label="Tentative Actions"
      className="tentative-actions"
      role="status"
    >
      <strong>Tentative Actions</strong>
      {actions.map((action) => (
        <p
          className={
            action.status === "REJECTED" ? "tentative-rejected" : undefined
          }
          key={action.envelope.commandId}
        >
          {action.context.label} —{" "}
          {action.status === "TENTATIVE"
            ? "Tentative"
            : `Rejected: ${action.rejection?.message ?? "The server rejected this Tentative Action."}`}
        </p>
      ))}
    </div>
  );
}

function redemptionIds(value: unknown) {
  if (!isRecord(value) || !isRecord(value.data)) {
    return undefined;
  }
  const { childProfile, redemption } = value.data;
  if (
    !isRecord(childProfile) ||
    typeof childProfile.id !== "string" ||
    !isRecord(redemption) ||
    typeof redemption.id !== "string"
  ) {
    return undefined;
  }
  return {
    childProfileId: childProfile.id,
    redemptionId: redemption.id,
  };
}

function childPosition(
  value: unknown,
):
  | (Pick<ChildProfileView, "id" | "availableStars" | "reservedStars"> &
      Partial<Pick<ChildProfileView, "bankDayStatus">>)
  | undefined {
  if (!isRecord(value) || !isRecord(value.data)) {
    return undefined;
  }
  const { childProfile } = value.data;
  if (
    !isRecord(childProfile) ||
    typeof childProfile.id !== "string" ||
    typeof childProfile.availableStars !== "number" ||
    typeof childProfile.reservedStars !== "number"
  ) {
    return undefined;
  }
  return {
    id: childProfile.id,
    availableStars: childProfile.availableStars,
    reservedStars: childProfile.reservedStars,
    ...(childProfile.bankDayStatus === "DUE" ||
    childProfile.bankDayStatus === "OVERDUE" ||
    childProfile.bankDayStatus === "NOT_DUE"
      ? { bankDayStatus: childProfile.bankDayStatus }
      : {}),
  };
}

function catalogRewardFromResult(
  value: unknown,
): CatalogRewardView | undefined {
  if (!isRecord(value) || !isRecord(value.data)) {
    return undefined;
  }
  const reward = value.data.catalogReward;
  if (
    !isRecord(reward) ||
    typeof reward.id !== "string" ||
    typeof reward.name !== "string" ||
    typeof reward.currentPrice !== "number" ||
    (reward.status !== "ACTIVE" &&
      reward.status !== "SUSPENDED" &&
      reward.status !== "REMOVED") ||
    typeof reward.createdAt !== "string" ||
    typeof reward.updatedAt !== "string"
  ) {
    return undefined;
  }
  const upcomingChange = catalogUpcomingChange(reward.upcomingChange);
  if (upcomingChange === undefined) {
    return undefined;
  }
  return {
    id: reward.id,
    name: reward.name,
    currentPrice: reward.currentPrice,
    status: reward.status,
    upcomingChange,
    createdAt: reward.createdAt,
    updatedAt: reward.updatedAt,
  };
}

function catalogUpcomingChange(
  value: unknown,
): CatalogRewardView["upcomingChange"] | undefined {
  if (value === null) {
    return null;
  }
  if (!isRecord(value) || typeof value.effectiveAt !== "string") {
    return undefined;
  }
  if (value.type === "REMOVAL") {
    return { type: "REMOVAL", effectiveAt: value.effectiveAt };
  }
  if (value.type === "PRICE_CHANGE" && typeof value.price === "number") {
    return {
      type: "PRICE_CHANGE",
      price: value.price,
      effectiveAt: value.effectiveAt,
    };
  }
  return undefined;
}

function redemptionFromResult(value: unknown): RedemptionView | undefined {
  if (!isRecord(value) || !isRecord(value.data)) {
    return undefined;
  }
  const redemption = value.data.redemption;
  if (
    !isRecord(redemption) ||
    typeof redemption.id !== "string" ||
    typeof redemption.childProfileId !== "string" ||
    typeof redemption.childDisplayName !== "string" ||
    typeof redemption.catalogRewardId !== "string" ||
    typeof redemption.rewardName !== "string" ||
    typeof redemption.price !== "number" ||
    (redemption.status !== "PENDING" &&
      redemption.status !== "FULFILLED" &&
      redemption.status !== "CANCELLED") ||
    !isNullableString(redemption.fulfillmentNote) ||
    !isNullableString(redemption.cancellationReason) ||
    typeof redemption.createdAt !== "string" ||
    typeof redemption.updatedAt !== "string" ||
    !isNullableString(redemption.resolvedAt)
  ) {
    return undefined;
  }
  return {
    id: redemption.id,
    childProfileId: redemption.childProfileId,
    childDisplayName: redemption.childDisplayName,
    catalogRewardId: redemption.catalogRewardId,
    rewardName: redemption.rewardName,
    price: redemption.price,
    status: redemption.status,
    fulfillmentNote: redemption.fulfillmentNote,
    cancellationReason: redemption.cancellationReason,
    createdAt: redemption.createdAt,
    updatedAt: redemption.updatedAt,
    resolvedAt: redemption.resolvedAt,
  };
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === "string";
}

function upsertById<T extends { id: string }>(items: T[], accepted: T) {
  return items.some((item) => item.id === accepted.id)
    ? items.map((item) => (item.id === accepted.id ? accepted : item))
    : [accepted, ...items];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function RedemptionSheet({
  child,
  completesBankDay,
  household,
  catalogRewards,
  onAccepted,
  onContributionAccepted,
  onClose,
  onTentative,
  submitAction,
}: {
  child: ChildProfileView;
  completesBankDay: boolean;
  household: HouseholdView;
  catalogRewards: CatalogRewardView[];
  onAccepted: (result: {
    childProfileId: string;
    redemptionId: string;
  }) => void;
  onContributionAccepted: () => void;
  onClose: () => void;
  onTentative: (commandId: string) => void;
  submitAction: SubmitTentativeAction;
}) {
  const [mode, setMode] = useState<"choose" | "purchase">("choose");
  const [error, setError] = useState("");
  const [submittingId, setSubmittingId] = useState<string>();
  const activeRewards = catalogRewards.filter(
    (reward) => reward.status === "ACTIVE",
  );

  if (mode === "purchase") {
    return (
      <PurchaseContributionSheet
        child={child}
        household={household}
        onAccepted={onContributionAccepted}
        onClose={onClose}
        onGoBack={() => setMode("choose")}
        onTentative={onClose}
        submitAction={submitAction}
      />
    );
  }

  async function redeem(reward: CatalogRewardView) {
    setError("");
    setSubmittingId(reward.id);
    const commandId = crypto.randomUUID();
    const outcome = await submitAction(
      {
        commandId,
        type: "REDEMPTION_CREATE",
        causalPredecessorIds: [],
        payload: {
          childProfileId: child.id,
          catalogRewardId: reward.id,
        },
      },
      {
        label: `Redeem ${reward.name} for ${child.displayName}${completesBankDay ? " and complete Bank Day" : ""}`,
        childProfileId: child.id,
        childDisplayName: child.displayName,
        causalDependencies: {
          produces: { type: "REDEMPTION", id: commandId },
          requires: [
            { type: "CHILD_PROFILE", id: child.id },
            { type: "CATALOG_REWARD", id: reward.id },
          ],
        },
      },
    );
    if (outcome.status === "REJECTED") {
      setError(outcome.error.message);
      setSubmittingId(undefined);
      return;
    }
    if (outcome.status === "TENTATIVE") {
      onTentative(commandId);
      return;
    }
    const ids = redemptionIds(outcome.result);
    if (!ids) {
      setError("The accepted Redemption response was incomplete.");
      setSubmittingId(undefined);
      return;
    }
    onAccepted(ids);
  }

  return (
    <div className="sheet-backdrop">
      <section
        aria-labelledby="redemption-sheet-title"
        aria-modal="true"
        className="award-sheet"
        onKeyDown={(event) => trapDialogFocus(event, onClose)}
        role="dialog"
      >
        <p className="visually-hidden" role="status">
          Redeem for {child.displayName}
        </p>
        <div className="sheet-heading">
          <div>
            <p className="eyebrow">Catalog Redemption</p>
            <h2 id="redemption-sheet-title">Redeem for {child.displayName}</h2>
          </div>
          <button
            aria-label="Close Redemption"
            className="text-button"
            onClick={onClose}
            type="button"
          >
            Close
          </button>
        </div>

        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}

        <button
          className="secondary-button"
          onClick={() => setMode("purchase")}
          type="button"
        >
          Purchase Contribution
        </button>

        {activeRewards.length > 0 ? (
          <div className="redemption-reward-list">
            {activeRewards.map((reward) => {
              const affordable = child.availableStars >= reward.currentPrice;
              const shortfall = reward.currentPrice - child.availableStars;
              return (
                <div
                  aria-label={`${reward.name} Catalog Reward`}
                  className="redemption-reward-card"
                  key={reward.id}
                  role="group"
                >
                  <div className="redemption-reward-heading">
                    <strong>{reward.name}</strong>
                    <span>{reward.currentPrice} Stars</span>
                  </div>
                  {!affordable ? (
                    <p className="redemption-shortfall">
                      Needs {shortfall} more Stars
                    </p>
                  ) : null}
                  <button
                    className="primary-button"
                    disabled={!affordable || submittingId === reward.id}
                    onClick={() => void redeem(reward)}
                    type="button"
                  >
                    {affordable
                      ? `Redeem for ${reward.currentPrice} Stars`
                      : "Not enough Stars"}
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="empty-catalog">No active Catalog Rewards yet.</p>
        )}
      </section>
    </div>
  );
}

function PurchaseContributionSheet({
  child,
  household,
  onAccepted,
  onClose,
  onGoBack,
  onTentative,
  submitAction,
}: {
  child: ChildProfileView;
  household: HouseholdView;
  onAccepted: () => void;
  onClose: () => void;
  onGoBack: () => void;
  onTentative: () => void;
  submitAction: SubmitTentativeAction;
}) {
  const [itemDescription, setItemDescription] = useState("");
  const [itemPrice, setItemPrice] = useState("");
  const [starAmount, setStarAmount] = useState("");
  const [reviewing, setReviewing] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const confirmButton = useRef<HTMLButtonElement>(null);
  const itemPriceMinorUnits = toMinorUnits(itemPrice, household.currency);
  const starAmountNumber = Number(starAmount);
  let roundedValueMinorUnits: number | undefined;
  try {
    roundedValueMinorUnits = convertStarsToMinorUnits(
      starAmountNumber,
      household.conversionRate.stars,
      household.conversionRate.minorUnits,
    );
  } catch {
    roundedValueMinorUnits = undefined;
  }
  const valid =
    itemDescription.trim().length > 0 &&
    itemPriceMinorUnits !== undefined &&
    Number.isInteger(starAmountNumber) &&
    starAmountNumber > 0 &&
    roundedValueMinorUnits !== undefined;

  useEffect(() => {
    if (reviewing) {
      queueMicrotask(() => confirmButton.current?.focus());
    }
  }, [reviewing]);

  function beginReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid) {
      setError(
        "Enter an item, a positive item price, and a positive whole-Star amount.",
      );
      return;
    }
    if (starAmountNumber > child.availableStars) {
      setError("This Child Profile does not have enough Available Stars.");
      return;
    }
    if (
      roundedValueMinorUnits === undefined ||
      roundedValueMinorUnits > itemPriceMinorUnits
    ) {
      setError(
        "The Purchase Contribution cannot exceed the item price because Thrive Bank does not create cash change.",
      );
      return;
    }
    setError("");
    setReviewing(true);
  }

  async function confirm() {
    if (
      !valid ||
      roundedValueMinorUnits === undefined ||
      roundedValueMinorUnits > itemPriceMinorUnits
    ) {
      return;
    }
    const normalizedDescription = itemDescription
      .trim()
      .replaceAll(/\s+/gu, " ");
    const outcome = await submitAction(
      {
        commandId: crypto.randomUUID(),
        type: "PURCHASE_CONTRIBUTION",
        causalPredecessorIds: [],
        payload: {
          childProfileId: child.id,
          itemDescription: normalizedDescription,
          itemPriceMinorUnits,
          starAmount: starAmountNumber,
        },
      },
      {
        label: `Contribute ${starAmountNumber} Stars toward ${normalizedDescription} for ${child.displayName}`,
        childProfileId: child.id,
        childDisplayName: child.displayName,
        causalDependencies: {
          requires: [{ type: "CHILD_PROFILE", id: child.id }],
        },
      },
    );
    setError("");
    setSubmitting(true);
    if (outcome.status === "REJECTED") {
      setError(outcome.error.message);
      setReviewing(false);
      setSubmitting(false);
      return;
    }
    if (outcome.status === "TENTATIVE") {
      onTentative();
      return;
    }
    onAccepted();
  }

  return (
    <div className="sheet-backdrop">
      {!reviewing ? (
        <section
          aria-labelledby="purchase-contribution-title"
          aria-modal="true"
          className="award-sheet"
          onKeyDown={(event) => trapDialogFocus(event, onClose)}
          role="dialog"
        >
          <div className="sheet-heading">
            <div>
              <p className="eyebrow">Purchase Contribution</p>
              <h2 id="purchase-contribution-title">
                Purchase Contribution for {child.displayName}
              </h2>
            </div>
            <button
              aria-label="Close Purchase Contribution"
              className="text-button"
              onClick={onClose}
              type="button"
            >
              Close
            </button>
          </div>
          <form className="award-form" onSubmit={beginReview}>
            <Field label="Item description">
              <input
                autoFocus
                maxLength={120}
                onChange={(event) => setItemDescription(event.target.value)}
                required
                value={itemDescription}
              />
            </Field>
            <Field label="Item price">
              <input
                inputMode="decimal"
                min="0.01"
                onChange={(event) => setItemPrice(event.target.value)}
                required
                step="any"
                type="number"
                value={itemPrice}
              />
            </Field>
            <Field label="Star amount">
              <input
                inputMode="numeric"
                min="1"
                onChange={(event) => setStarAmount(event.target.value)}
                required
                step="1"
                type="number"
                value={starAmount}
              />
            </Field>
            {error ? (
              <p className="form-error" role="alert">
                {error}
              </p>
            ) : null}
            <div className="review-actions">
              <button
                className="secondary-button"
                onClick={onGoBack}
                type="button"
              >
                Go back
              </button>
              <button
                className="primary-button"
                disabled={!valid}
                type="submit"
              >
                Review Purchase Contribution
              </button>
            </div>
          </form>
        </section>
      ) : (
        <section
          aria-labelledby="purchase-contribution-review-title"
          aria-modal="true"
          className="award-review"
          onKeyDown={(event) =>
            trapDialogFocus(event, () => setReviewing(false))
          }
          role="alertdialog"
        >
          <p className="eyebrow">Confirm completed use</p>
          <h2 id="purchase-contribution-review-title">
            Review Purchase Contribution for {child.displayName}
          </h2>
          <dl>
            <div>
              <dt>Item</dt>
              <dd>{itemDescription.trim()}</dd>
            </div>
            <div>
              <dt>Stars</dt>
              <dd>{starAmountNumber} Stars</dd>
            </div>
            <div>
              <dt>Rounded cash value</dt>
              <dd>
                {formatMinorUnits(roundedValueMinorUnits!, household.currency)}
              </dd>
            </div>
            <div>
              <dt>Item price</dt>
              <dd>
                {formatMinorUnits(itemPriceMinorUnits!, household.currency)}
              </dd>
            </div>
            <div>
              <dt>Remaining real-world price</dt>
              <dd>
                {formatMinorUnits(
                  itemPriceMinorUnits! - roundedValueMinorUnits!,
                  household.currency,
                )}
              </dd>
            </div>
          </dl>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="review-actions">
            <button
              className="secondary-button"
              onClick={() => setReviewing(false)}
              type="button"
            >
              Go back
            </button>
            <button
              className="primary-button"
              disabled={submitting}
              onClick={() => void confirm()}
              ref={confirmButton}
              type="button"
            >
              Confirm {starAmountNumber}-star contribution
            </button>
          </div>
        </section>
      )}
    </div>
  );
}

function FulfillRedemptionSheet({
  redemption,
  onAccepted,
  onClose,
  onTentative,
  submitAction,
}: {
  redemption: RedemptionView;
  onAccepted: () => void;
  onClose: () => void;
  onTentative: () => void;
  submitAction: SubmitTentativeAction;
}) {
  const [note, setNote] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const confirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    queueMicrotask(() => confirmButton.current?.focus());
  }, []);

  async function confirm() {
    setError("");
    setSubmitting(true);
    const trimmedNote = note.trim().replaceAll(/\s+/gu, " ");
    const outcome = await submitAction(
      {
        commandId: crypto.randomUUID(),
        type: "REDEMPTION_FULFILL",
        causalPredecessorIds: [],
        payload: {
          redemptionId: redemption.id,
          ...(trimmedNote ? { note: trimmedNote } : {}),
        },
      },
      {
        label: `Mark ${redemption.rewardName} fulfilled for ${redemption.childDisplayName}`,
        childProfileId: redemption.childProfileId,
        childDisplayName: redemption.childDisplayName,
        causalDependencies: {
          requires: [{ type: "REDEMPTION", id: redemption.id }],
        },
      },
    );
    if (outcome.status === "REJECTED") {
      setError(outcome.error.message);
      setSubmitting(false);
      return;
    }
    if (outcome.status === "TENTATIVE") {
      onTentative();
      return;
    }
    onAccepted();
  }

  return (
    <div className="sheet-backdrop">
      <section
        aria-labelledby="fulfill-redemption-title"
        aria-modal="true"
        className="award-review"
        onKeyDown={(event) => trapDialogFocus(event, onClose)}
        role="alertdialog"
      >
        <p className="eyebrow">Fulfillment</p>
        <h2 id="fulfill-redemption-title">
          Mark {redemption.rewardName} fulfilled for{" "}
          {redemption.childDisplayName}
        </h2>
        <Field label="Optional note">
          <input
            maxLength={120}
            onChange={(event) => setNote(event.target.value)}
            value={note}
          />
        </Field>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="review-actions">
          <button className="secondary-button" onClick={onClose} type="button">
            Go back
          </button>
          <button
            className="primary-button"
            disabled={submitting}
            onClick={() => void confirm()}
            ref={confirmButton}
            type="button"
          >
            Confirm fulfillment
          </button>
        </div>
      </section>
    </div>
  );
}

function CancelRedemptionSheet({
  redemption,
  onAccepted,
  onClose,
  onTentative,
  submitAction,
}: {
  redemption: RedemptionView;
  onAccepted: () => void;
  onClose: () => void;
  onTentative: () => void;
  submitAction: SubmitTentativeAction;
}) {
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const confirmButton = useRef<HTMLButtonElement>(null);
  const valid = reason.trim().length > 0;

  useEffect(() => {
    queueMicrotask(() => confirmButton.current?.focus());
  }, []);

  async function confirm() {
    if (!valid) {
      return;
    }
    setError("");
    setSubmitting(true);
    const trimmedReason = reason.trim().replaceAll(/\s+/gu, " ");
    const outcome = await submitAction(
      {
        commandId: crypto.randomUUID(),
        type: "REDEMPTION_CANCEL",
        causalPredecessorIds: [],
        payload: {
          redemptionId: redemption.id,
          reason: trimmedReason,
        },
      },
      {
        label: `Cancel ${redemption.rewardName} for ${redemption.childDisplayName}`,
        childProfileId: redemption.childProfileId,
        childDisplayName: redemption.childDisplayName,
        causalDependencies: {
          requires: [{ type: "REDEMPTION", id: redemption.id }],
        },
      },
    );
    if (outcome.status === "REJECTED") {
      setError(outcome.error.message);
      setSubmitting(false);
      return;
    }
    if (outcome.status === "TENTATIVE") {
      onTentative();
      return;
    }
    onAccepted();
  }

  return (
    <div className="sheet-backdrop">
      <section
        aria-labelledby="cancel-redemption-title"
        aria-modal="true"
        className="award-review suspension-review"
        onKeyDown={(event) => trapDialogFocus(event, onClose)}
        role="alertdialog"
      >
        <p className="eyebrow">Redemption Cancellation</p>
        <h2 id="cancel-redemption-title">
          Cancel {redemption.rewardName} for {redemption.childDisplayName}
        </h2>
        <Field
          help="A reason is required to cancel a pending Redemption."
          label="Reason"
        >
          <input
            maxLength={120}
            onChange={(event) => setReason(event.target.value)}
            required
            value={reason}
          />
        </Field>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="review-actions">
          <button className="secondary-button" onClick={onClose} type="button">
            Go back
          </button>
          <button
            className="danger-button"
            disabled={submitting || !valid}
            onClick={() => void confirm()}
            ref={confirmButton}
            type="button"
          >
            Confirm cancellation
          </button>
        </div>
      </section>
    </div>
  );
}

function HouseholdSetup() {
  const ready = useClientReady();
  const [name, setName] = useState("");
  const defaultTimeZone = ready
    ? Intl.DateTimeFormat().resolvedOptions().timeZone
    : "";
  const [timeZoneOverride, setTimeZone] = useState<string>();
  const timeZone = timeZoneOverride ?? defaultTimeZone;
  const [bankDay, setBankDay] = useState("SATURDAY");
  const [currency, setCurrency] = useState("USD");
  const [rateStars, setRateStars] = useState("3");
  const [rateCurrency, setRateCurrency] = useState("1.00");
  const [awardWarningThreshold, setAwardWarningThreshold] = useState("25");
  const [rewardName, setRewardName] = useState("");
  const [rewardPrice, setRewardPrice] = useState("");
  const [catalogRewards, setCatalogRewards] = useState<
    { name: string; price: number }[]
  >([]);
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");

    const minorUnits = toMinorUnits(rateCurrency, currency);
    if (minorUnits === undefined) {
      setError("Enter a valid positive currency value.");
      return;
    }

    setSubmitting(true);
    const response = await fetch("/api/v1/households", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name,
        timeZone,
        bankDay,
        currency: currency.toUpperCase(),
        conversionRate: {
          stars: Number(rateStars),
          minorUnits,
        },
        awardWarningThreshold: Number(awardWarningThreshold),
        catalogRewards,
      }),
    });

    if (!response.ok) {
      const result = (await response.json()) as ErrorResponse;
      setError(result.error?.message ?? "The Household could not be created.");
      setSubmitting(false);
      return;
    }

    const result = (await response.json()) as HouseholdResponse;
    window.location.replace(`/home?household=${result.data.household.id}`);
  }

  return (
    <>
      <section className="setup-intro">
        <p className="eyebrow">Private family space</p>
        <h2>Set up your Household</h2>
        <p>
          Choose the rules that will apply to every Star in this Household. You
          can add Catalog Rewards later.
        </p>
      </section>

      <form className="household-form" onSubmit={submit}>
        <Field label="Household name">
          <input
            autoComplete="organization"
            disabled={!ready}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            required
            value={name}
          />
        </Field>

        <Field
          help="Use an IANA name such as America/Los_Angeles."
          label="Time zone"
        >
          <input
            autoComplete="off"
            disabled={!ready}
            onChange={(event) => setTimeZone(event.target.value)}
            required
            value={timeZone}
          />
        </Field>

        <Field label="Weekly Bank Day">
          <select
            disabled={!ready}
            onChange={(event) => setBankDay(event.target.value)}
            value={bankDay}
          >
            {bankDays.map((day) => (
              <option key={day} value={day}>
                {titleCase(day)}
              </option>
            ))}
          </select>
        </Field>

        <fieldset disabled={!ready}>
          <legend>Fixed Conversion Rate</legend>
          <p className="field-help">
            Currency and Conversion Rate cannot change after setup.
          </p>
          <div className="rate-grid">
            <Field accessibleLabel="Stars in the Conversion Rate" label="Stars">
              <input
                inputMode="numeric"
                min="1"
                onChange={(event) => setRateStars(event.target.value)}
                required
                type="number"
                value={rateStars}
              />
            </Field>
            <span aria-hidden="true">=</span>
            <Field
              accessibleLabel="Currency value in the Conversion Rate"
              label="Currency amount"
            >
              <input
                inputMode="decimal"
                min="0.01"
                onChange={(event) => setRateCurrency(event.target.value)}
                required
                step="any"
                type="number"
                value={rateCurrency}
              />
            </Field>
          </div>
          <Field
            help="Enter a three-letter ISO code, such as USD."
            label="Currency"
          >
            <input
              autoCapitalize="characters"
              maxLength={3}
              minLength={3}
              onChange={(event) =>
                setCurrency(event.target.value.toUpperCase())
              }
              pattern="[A-Z]{3}"
              required
              value={currency}
            />
          </Field>
        </fieldset>

        <Field
          help="Awards at or above this whole-Star amount require a separate review."
          label="Award Warning Threshold"
        >
          <input
            disabled={!ready}
            inputMode="numeric"
            min="1"
            onChange={(event) => setAwardWarningThreshold(event.target.value)}
            required
            step="1"
            type="number"
            value={awardWarningThreshold}
          />
        </Field>

        <fieldset disabled={!ready}>
          <legend>Optional Catalog Rewards</legend>
          <p className="field-help">
            Add non-cash family choices now, or create them later in Household
            settings.
          </p>
          <Field accessibleLabel="Optional reward name" label="Reward name">
            <input
              maxLength={80}
              onChange={(event) => setRewardName(event.target.value)}
              value={rewardName}
            />
          </Field>
          <Field accessibleLabel="Optional reward price" label="Reward price">
            <input
              inputMode="numeric"
              min="1"
              onChange={(event) => setRewardPrice(event.target.value)}
              step="1"
              type="number"
              value={rewardPrice}
            />
          </Field>
          <button
            className="secondary-button"
            disabled={
              !rewardName.trim() ||
              !Number.isInteger(Number(rewardPrice)) ||
              Number(rewardPrice) <= 0
            }
            onClick={() => {
              setCatalogRewards((current) => [
                ...current,
                { name: rewardName.trim(), price: Number(rewardPrice) },
              ]);
              setRewardName("");
              setRewardPrice("");
            }}
            type="button"
          >
            Add setup reward
          </button>
          {catalogRewards.length > 0 ? (
            <ul className="setup-reward-list" aria-label="Setup rewards">
              {catalogRewards.map((reward, index) => (
                <li key={`${reward.name}-${index}`}>
                  <span>
                    {reward.name} — {reward.price} Stars
                  </span>
                  <button
                    aria-label={`Remove ${reward.name} from setup`}
                    className="text-button"
                    onClick={() =>
                      setCatalogRewards((current) =>
                        current.filter((_, itemIndex) => itemIndex !== index),
                      )
                    }
                    type="button"
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
        </fieldset>

        <aside className="symbolic-note" aria-labelledby="symbolic-title">
          <p className="eyebrow">Family learning system</p>
          <h3 id="symbolic-title">
            Stars are symbolic family value, not real money.
          </h3>
          <p>
            Thrive Bank records family promises. It does not hold funds or give
            children credentials.
          </p>
        </aside>

        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <button
          className="primary-button"
          disabled={!ready || submitting}
          type="submit"
        >
          {submitting
            ? "Creating Household..."
            : `Create ${name.trim() || "Household"}`}
        </button>
      </form>
    </>
  );
}

function Catalog({
  rewards,
  setRewards,
  submitAction,
  tentativeActions,
  timeZone,
}: {
  rewards: CatalogRewardView[];
  setRewards: Dispatch<SetStateAction<CatalogRewardView[]>>;
  submitAction: SubmitTentativeAction;
  tentativeActions: TentativeAction[];
  timeZone: string;
}) {
  const [name, setName] = useState("");
  const [price, setPrice] = useState("");
  const [newPrices, setNewPrices] = useState<Record<string, string>>({});
  const [suspendingReward, setSuspendingReward] = useState<CatalogRewardView>();
  const [error, setError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const suspensionConfirmButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (suspendingReward) {
      queueMicrotask(() => suspensionConfirmButton.current?.focus());
    }
  }, [suspendingReward]);

  async function createReward(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSubmitting(true);
    const normalizedName = name.trim().replaceAll(/\s+/gu, " ");
    const rewardPrice = Number(price);
    const commandId = crypto.randomUUID();
    const now = new Date().toISOString();
    setRewards((current) => [
      ...current,
      {
        id: commandId,
        name: normalizedName,
        currentPrice: rewardPrice,
        status: "ACTIVE",
        upcomingChange: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    const outcome = await submitAction(
      {
        commandId,
        type: "CATALOG_REWARD_CREATE",
        causalPredecessorIds: [],
        payload: { name: normalizedName, price: rewardPrice },
      },
      {
        label: `Create Catalog Reward ${normalizedName} for ${rewardPrice} Stars`,
        causalDependencies: {
          produces: { type: "CATALOG_REWARD", id: commandId },
        },
      },
    );
    if (outcome.status === "REJECTED") {
      setRewards((current) =>
        current.filter((reward) => reward.id !== commandId),
      );
      setError(outcome.error.message);
      setSubmitting(false);
      return;
    }
    setName("");
    setPrice("");
    setSubmitting(false);
  }

  async function updateReward(
    reward: CatalogRewardView,
    action: "CHANGE_PRICE" | "REMOVE" | "SUSPEND",
  ) {
    setError("");
    const nextPrice = Number(newPrices[reward.id]);
    const commandId = crypto.randomUUID();
    const envelope: OfflineCommand =
      action === "CHANGE_PRICE"
        ? {
            commandId,
            type: "CATALOG_REWARD_CHANGE_PRICE",
            causalPredecessorIds: [],
            payload: { catalogRewardId: reward.id, price: nextPrice },
          }
        : action === "REMOVE"
          ? {
              commandId,
              type: "CATALOG_REWARD_REMOVE",
              causalPredecessorIds: [],
              payload: { catalogRewardId: reward.id },
            }
          : {
              commandId,
              type: "CATALOG_REWARD_SUSPEND",
              causalPredecessorIds: [],
              payload: { catalogRewardId: reward.id },
            };
    const label =
      action === "CHANGE_PRICE"
        ? `Schedule ${reward.name} price at ${nextPrice} Stars`
        : action === "REMOVE"
          ? `Schedule removal of ${reward.name}`
          : `Suspend ${reward.name}`;
    const outcome = await submitAction(envelope, {
      label,
      causalDependencies: {
        requires: [{ type: "CATALOG_REWARD", id: reward.id }],
      },
    });
    if (outcome.status === "REJECTED") {
      setError(outcome.error.message);
      return false;
    }
    if (action === "CHANGE_PRICE") {
      setNewPrices((current) => ({ ...current, [reward.id]: "" }));
    }
    return true;
  }

  return (
    <section
      aria-labelledby="catalog-title"
      aria-label="Catalog"
      className="catalog"
    >
      <div className="section-heading">
        <div>
          <p className="eyebrow">Household settings</p>
          <h2 id="catalog-title">Catalog</h2>
        </div>
        <span>
          {
            rewards.filter(
              (reward) =>
                reward.status === "ACTIVE" &&
                !tentativeActions.some(
                  (action) =>
                    action.envelope.type === "CATALOG_REWARD_CREATE" &&
                    action.envelope.commandId === reward.id,
                ),
            ).length
          }{" "}
          active
        </span>
      </div>

      {rewards.length > 0 ? (
        <div className="catalog-list">
          {rewards.map((reward) => {
            const nextPrice = Number(newPrices[reward.id]);
            const rewardAction = tentativeActions.find(
              (action) =>
                action.envelope.type === "CATALOG_REWARD_CREATE" &&
                action.envelope.commandId === reward.id,
            );
            return (
              <article
                aria-label={`${reward.name} Catalog Reward`}
                className={`catalog-card${rewardAction ? " tentative-card" : ""}`}
                key={reward.id}
              >
                <div className="catalog-card-heading">
                  <h3>{reward.name}</h3>
                  {rewardAction ? (
                    <span className="tentative-label">
                      {rewardAction.status === "TENTATIVE"
                        ? "Tentative"
                        : "Rejected"}
                    </span>
                  ) : null}
                  {!rewardAction ? (
                    <span
                      className={`catalog-status catalog-status-${reward.status.toLowerCase()}`}
                    >
                      {titleCase(reward.status)}
                    </span>
                  ) : null}
                </div>
                <p className="catalog-price">
                  Current price: {reward.currentPrice} Stars
                </p>
                {reward.upcomingChange ? (
                  <div className="upcoming-change">
                    <strong>
                      {reward.upcomingChange.type === "PRICE_CHANGE"
                        ? `Upcoming price: ${reward.upcomingChange.price} Stars`
                        : "Upcoming removal"}
                    </strong>
                    <span>
                      Takes effect{" "}
                      {formatBoundary(
                        reward.upcomingChange.effectiveAt,
                        timeZone,
                      )}
                    </span>
                  </div>
                ) : null}
                {reward.status !== "REMOVED" && !rewardAction ? (
                  <div className="catalog-actions">
                    <Field label="New price">
                      <input
                        inputMode="numeric"
                        min="1"
                        onChange={(event) =>
                          setNewPrices((current) => ({
                            ...current,
                            [reward.id]: event.target.value,
                          }))
                        }
                        step="1"
                        type="number"
                        value={newPrices[reward.id] ?? ""}
                      />
                    </Field>
                    <button
                      className="secondary-button"
                      disabled={!Number.isInteger(nextPrice) || nextPrice <= 0}
                      onClick={() => void updateReward(reward, "CHANGE_PRICE")}
                      type="button"
                    >
                      {Number.isInteger(nextPrice) && nextPrice > 0
                        ? `Schedule ${nextPrice}-star price`
                        : "Schedule new price"}
                    </button>
                    <button
                      className="text-button"
                      onClick={() => void updateReward(reward, "REMOVE")}
                      type="button"
                    >
                      Schedule removal
                    </button>
                    {reward.status === "ACTIVE" ? (
                      <button
                        className="danger-button"
                        onClick={() => setSuspendingReward(reward)}
                        type="button"
                      >
                        Suspend now
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </article>
            );
          })}
        </div>
      ) : (
        <p className="empty-catalog">
          Create a Catalog Reward when the Household agrees on a non-cash
          choice.
        </p>
      )}

      <form className="catalog-form" onSubmit={createReward}>
        <Field label="Catalog Reward name">
          <input
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            required
            value={name}
          />
        </Field>
        <Field label="Catalog Reward price">
          <input
            inputMode="numeric"
            min="1"
            onChange={(event) => setPrice(event.target.value)}
            required
            step="1"
            type="number"
            value={price}
          />
        </Field>
        {error ? (
          <p className="form-error" role="alert">
            {error}
          </p>
        ) : null}
        <button
          className="primary-button"
          disabled={
            submitting ||
            !name.trim() ||
            !Number.isInteger(Number(price)) ||
            Number(price) <= 0
          }
          type="submit"
        >
          {submitting
            ? "Creating Catalog Reward..."
            : name.trim()
              ? `Create ${name.trim()} Catalog Reward`
              : "Create Catalog Reward"}
        </button>
      </form>
      {suspendingReward ? (
        <div className="sheet-backdrop">
          <section
            aria-labelledby="suspension-review-title"
            aria-modal="true"
            className="award-review suspension-review"
            onKeyDown={(event) =>
              trapDialogFocus(event, () => setSuspendingReward(undefined))
            }
            role="alertdialog"
          >
            <p className="eyebrow">Immediate safety action</p>
            <h2 id="suspension-review-title">
              Suspend {suspendingReward.name}
            </h2>
            <p>
              New Redemptions will stop immediately. Existing pending
              Redemptions remain unchanged.
            </p>
            <div className="review-actions">
              <button
                className="secondary-button"
                onClick={() => setSuspendingReward(undefined)}
                type="button"
              >
                Go back
              </button>
              <button
                className="danger-button"
                onClick={async () => {
                  if (await updateReward(suspendingReward, "SUSPEND")) {
                    setSuspendingReward(undefined);
                  }
                }}
                ref={suspensionConfirmButton}
                type="button"
              >
                Confirm suspension
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </section>
  );
}

function HouseholdPicker({ households }: { households: HouseholdView[] }) {
  return (
    <section className="household-picker">
      <p className="eyebrow">Choose a Household</p>
      <h2>Which Household are you using?</h2>
      <div className="household-links">
        {households.map((household) => (
          <a href={`/home?household=${household.id}`} key={household.id}>
            <strong>{household.name}</strong>
            <span>{titleCase(household.bankDay)} Bank Day</span>
          </a>
        ))}
      </div>
      <a className="secondary-link" href="/home?setup=new">
        Create another Household
      </a>
    </section>
  );
}

function HouseholdSummary({ household }: { household: HouseholdView }) {
  const currencyValue = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: household.currency,
  }).format(
    household.conversionRate.minorUnits /
      10 ** currencyFractionDigits(household.currency),
  );

  return (
    <>
      <section className="household-summary">
        <p className="eyebrow">Household settings</p>
        <h2>{household.name}</h2>
        <dl>
          <div>
            <dt>Conversion Rate</dt>
            <dd className="star-value">
              {household.conversionRate.stars} Stars = {currencyValue}
            </dd>
          </div>
          <div>
            <dt>Bank Day</dt>
            <dd>{titleCase(household.bankDay)} Bank Day</dd>
          </div>
          <div>
            <dt>Award Warning Threshold</dt>
            <dd className="star-value">
              {household.awardWarningThreshold} Stars or more
            </dd>
          </div>
          <div>
            <dt>Time zone</dt>
            <dd>{household.timeZone}</dd>
          </div>
        </dl>
      </section>
      <a
        className="secondary-link create-household-link"
        href="/home?setup=new"
      >
        Create another Household
      </a>
    </>
  );
}

export function Field({
  accessibleLabel,
  children,
  help,
  label,
}: {
  accessibleLabel?: string;
  children: ReactElement<{
    id?: string;
    "aria-describedby"?: string;
    disabled?: boolean;
  }>;
  help?: string;
  label: string;
}) {
  const generatedId = useId();
  const ready = useClientReady();
  const id = `${label.toLowerCase().replaceAll(/[^a-z0-9]+/g, "-")}-${generatedId.replaceAll(":", "")}`;
  const helpId = `${id}-help`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {cloneElement(children, {
        id,
        disabled: !ready || children.props.disabled,
        ...(accessibleLabel ? { "aria-label": accessibleLabel } : {}),
        ...(help ? { "aria-describedby": helpId } : {}),
      })}
      {help ? (
        <p className="field-help" id={helpId}>
          {help}
        </p>
      ) : null}
    </div>
  );
}

function currencyFractionDigits(currency: string) {
  return (
    new Intl.NumberFormat("en-US", {
      style: "currency",
      currency,
    }).resolvedOptions().maximumFractionDigits ?? 2
  );
}

function toMinorUnits(value: string, currency: string) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) {
    return undefined;
  }

  let fractionDigits: number;
  try {
    fractionDigits = currencyFractionDigits(currency);
  } catch {
    return undefined;
  }

  const [whole, fraction = ""] = value.split(".");
  if (fraction.length > fractionDigits) {
    return undefined;
  }
  const minorUnits =
    Number(whole) * 10 ** fractionDigits +
    Number(fraction.padEnd(fractionDigits, "0"));

  return Number.isSafeInteger(minorUnits) && minorUnits > 0
    ? minorUnits
    : undefined;
}

function formatMinorUnits(value: number, currency: string) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
  }).format(value / 10 ** currencyFractionDigits(currency));
}

function titleCase(value: string) {
  return `${value.charAt(0)}${value.slice(1).toLowerCase()}`;
}

function formatBoundary(value: string, timeZone: string) {
  // ICU versions join dates and times differently; keep hydration text stable.
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "long",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    })
      .formatToParts(new Date(value))
      .map(({ type, value: part }) => [type, part]),
  );
  return `${parts.weekday}, ${parts.month} ${parts.day}, ${parts.hour}:${parts.minute} ${parts.dayPeriod}`;
}

function childActionHref(
  householdId: string,
  childId: string,
  action: "award" | "redeem",
) {
  const query = new URLSearchParams({
    household: householdId,
    action,
    child: childId,
  });
  return `/home?${query.toString()}`;
}
