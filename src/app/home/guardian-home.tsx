import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";

import { BottomNav } from "./bottom-nav";
import { AuthorizedHouseholdCache } from "./authorized-household-cache";
import { HouseholdExperience } from "./household-experience";
import { SignOutButton } from "./sign-out-button";
import { TabLoading } from "./tab-loading";
import { auth } from "@/server/auth/auth";
import type { BankDayReview } from "@/server/bank-days/contract";
import { bankDayHandlers } from "@/server/bank-days/routes";
import { listCatalogRewards } from "@/server/catalog/repository";
import type { ChildProfileView } from "@/server/child-profiles/contract";
import { childProfileHandlers } from "@/server/child-profiles/routes";
import { database } from "@/server/db";
import { listOwnedHouseholds } from "@/server/households/repository";
import { listRedemptions } from "@/server/redemptions/repository";
import { readHouseholdCursor } from "@/server/sync/sequence";

export type GuardianHomeProps = {
  searchParams: Promise<{
    household?: string;
    setup?: string;
    action?: string;
    child?: string;
    notice?: string;
    tab?: string;
  }>;
};

export async function GuardianHome(
  { searchParams }: GuardianHomeProps,
  managementPage?: "catalog" | "child-profiles",
) {
  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) {
    redirect("/");
  }

  const households = await listOwnedHouseholds(database.db, session.user.id);
  const query = await searchParams;
  const activeTab =
    managementPage || query.tab === "manage" ? "manage" : "home";
  const homePath = managementPage ? `/home/${managementPage}` : "/home";
  const selectedHousehold =
    households.find((household) => household.id === query.household) ??
    (!query.household && households.length === 1 ? households[0] : undefined);
  if (query.household && !selectedHousehold) {
    redirect("/home?notice=unavailable");
  }
  const showSetup = households.length === 0 || query.setup === "new";
  if (selectedHousehold && !showSetup && !query.household) {
    const canonicalQuery = new URLSearchParams({
      household: selectedHousehold.id,
    });
    if (query.action) {
      canonicalQuery.set("action", query.action);
    }
    if (query.child) {
      canonicalQuery.set("child", query.child);
    }
    if (query.notice === "unavailable") {
      canonicalQuery.set("notice", query.notice);
    }
    if (activeTab === "manage" && !managementPage) {
      canonicalQuery.set("tab", activeTab);
    }
    redirect(`${homePath}?${canonicalQuery.toString()}`);
  }
  // Capture the cursor before the resources so it cannot be ahead of the rendered snapshot.
  const initialCursor = selectedHousehold
    ? await readHouseholdCursor(
        database.db,
        selectedHousehold.id,
        session.user.id,
      )
    : undefined;
  if (selectedHousehold && !initialCursor) redirect("/home?notice=unavailable");
  let childProfiles: ChildProfileView[] = [];
  if (selectedHousehold) {
    const response = await childProfileHandlers.list(
      new Request("http://internal.local/?includeArchived=true", {
        headers: requestHeaders,
      }),
      selectedHousehold.id,
    );
    if (response.status === 401) redirect("/");
    if (response.status === 404) redirect("/home?notice=unavailable");
    if (!response.ok) {
      throw new Error("The authorized Child Profiles could not be loaded.");
    }
    childProfiles = (
      (await response.json()) as { data: { childProfiles: ChildProfileView[] } }
    ).data.childProfiles;
  }
  const catalogRewards = selectedHousehold
    ? ((await listCatalogRewards(
        database.db,
        selectedHousehold.id,
        session.user.id,
        new Date(),
      )) ?? [])
    : [];
  const redemptions = selectedHousehold
    ? ((await listRedemptions(
        database.db,
        selectedHousehold.id,
        session.user.id,
      )) ?? [])
    : [];
  const bankDayReviews = selectedHousehold
    ? await Promise.all(
        childProfiles
          .filter((profile) => !profile.archivedAt)
          .map(async (profile) => {
            const response = await bankDayHandlers.read(
              new Request("http://internal.local/", {
                headers: requestHeaders,
              }),
              selectedHousehold.id,
              profile.id,
            );
            if (response.status === 401) redirect("/");
            if (response.status === 404) {
              // Archival or deletion can invalidate the earlier Child Profile snapshot.
              redirect(`/home?household=${selectedHousehold.id}`);
            }
            if (!response.ok) {
              throw new Error(
                "The authorized Bank Day review could not be loaded.",
              );
            }
            return (
              (await response.json()) as { data: { bankDay: BankDayReview } }
            ).data.bankDay;
          }),
      )
    : [];

  return (
    <main className="app-stage">
      <section
        className={`phone-frame home-screen${activeTab === "home" && selectedHousehold && !showSetup ? " minimal-home" : ""}`}
      >
        <header className="home-header">
          <div>
            <p className="eyebrow">Thrive Bank</p>
            <h1>
              {showSetup
                ? "Guardian Home"
                : managementPage === "catalog"
                  ? "Catalog"
                  : managementPage === "child-profiles"
                    ? "Child Profiles"
                    : activeTab === "manage"
                      ? "Manage"
                      : "Guardian Home"}
            </h1>
          </div>
          <SignOutButton guardianId={session.user.id} />
        </header>
        {managementPage && selectedHousehold && !showSetup ? (
          <Link
            className="secondary-link"
            href={`/home?household=${selectedHousehold.id}&tab=manage`}
          >
            Back to Manage
            <TabLoading destination="Manage" current={false} />
          </Link>
        ) : null}
        {query.notice === "unavailable" ? (
          <p className="offline-notice" role="status">
            That Household is no longer available.
          </p>
        ) : null}
        <HouseholdExperience
          guardianId={session.user.id}
          initialCursor={initialCursor}
          households={households}
          selectedHousehold={selectedHousehold}
          showSetup={showSetup}
          childProfiles={childProfiles}
          catalogRewards={catalogRewards}
          redemptions={redemptions}
          bankDayReviews={bankDayReviews}
          selectedAction={
            managementPage !== "child-profiles" &&
            (query.action === "award" || query.action === "redeem")
              ? query.action
              : undefined
          }
          selectedChildId={query.child}
          activeTab={activeTab}
          managementPage={managementPage}
        />
        {selectedHousehold ? (
          <AuthorizedHouseholdCache
            guardianId={session.user.id}
            householdId={selectedHousehold.id}
            activeTab={activeTab}
            version={[
              selectedHousehold.updatedAt,
              ...childProfiles.map((profile) =>
                [
                  profile.updatedAt,
                  profile.availableStars,
                  profile.reservedStars,
                  profile.bankDayStatus,
                ].join("-"),
              ),
              ...catalogRewards.map((reward) =>
                [
                  reward.updatedAt,
                  reward.status,
                  JSON.stringify(reward.upcomingChange),
                ].join("-"),
              ),
              ...redemptions.map((redemption) =>
                [redemption.updatedAt, redemption.status].join("-"),
              ),
            ].join(":")}
          />
        ) : null}
        {selectedHousehold ? (
          <BottomNav
            active={activeTab}
            householdId={selectedHousehold.id}
            manageRoot={!managementPage}
          />
        ) : null}
      </section>
    </main>
  );
}
