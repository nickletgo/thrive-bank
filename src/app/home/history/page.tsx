import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { BottomNav } from "../bottom-nav";
import { AuthorizedHouseholdCache } from "../authorized-household-cache";
import { HistoryExperience } from "./history-experience";
import { auth } from "@/server/auth/auth";
import type { ChildProfileView } from "@/server/child-profiles/contract";
import { childProfileHandlers } from "@/server/child-profiles/routes";
import type { HouseholdListResponse } from "@/server/households/contract";
import { householdHandlers } from "@/server/households/routes";

type HistoryPageProps = {
  searchParams: Promise<{
    household?: string;
    child?: string;
  }>;
};

export default async function History({ searchParams }: HistoryPageProps) {
  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) {
    redirect("/");
  }

  const householdsResponse = await householdHandlers.list(
    apiRequest(requestHeaders),
  );
  if (householdsResponse.status === 401) redirect("/");
  if (!householdsResponse.ok) {
    throw new Error("The authorized Households could not be loaded.");
  }
  const { households } =
    ((await householdsResponse.json()) as HouseholdListResponse).data;

  const query = await searchParams;
  const selectedHousehold =
    households.find((household) => household.id === query.household) ??
    (!query.household && households.length === 1 ? households[0] : undefined);

  if (!selectedHousehold) {
    redirect("/home");
  }

  const childProfilesResponse = await childProfileHandlers.list(
    new Request("http://internal.local/?includeArchived=true", { headers: requestHeaders }),
    selectedHousehold.id,
  );
  if (childProfilesResponse.status === 401) redirect("/");
  if (childProfilesResponse.status === 404) {
    redirect("/home");
  }
  if (!childProfilesResponse.ok) {
    throw new Error("The authorized Child Profiles could not be loaded.");
  }
  const { childProfiles } = (
    (await childProfilesResponse.json()) as {
      data: { childProfiles: ChildProfileView[] };
    }
  ).data;

  const selectedChildId =
    childProfiles.find((profile) => profile.id === query.child)?.id ??
    childProfiles[0]?.id;

  if (!query.household) {
    const canonicalQuery = new URLSearchParams({ household: selectedHousehold.id });
    if (selectedChildId) {
      canonicalQuery.set("child", selectedChildId);
    }
    redirect(`/home/history?${canonicalQuery}`);
  }

  return (
    <main className="app-stage">
      <section className="phone-frame home-screen">
        <header className="home-header">
          <div>
            <p className="eyebrow">Thrive Bank</p>
            <h1>History</h1>
          </div>
          <a
            className="text-button"
            href={`/home?household=${selectedHousehold.id}`}
          >
            Back to Home
          </a>
        </header>
        <HistoryExperience
          key={selectedHousehold.id}
          childProfiles={childProfiles}
          guardianId={session.user.id}
          householdId={selectedHousehold.id}
          initialChildId={selectedChildId}
        />
        <AuthorizedHouseholdCache
          guardianId={session.user.id}
          householdId={selectedHousehold.id}
          version={[
            ...childProfiles.map((profile) => profile.updatedAt),
          ].join(":")}
        />
        <BottomNav active="history" householdId={selectedHousehold.id} />
      </section>
    </main>
  );
}

// Builds a minimal Request carrying the incoming session cookie so we can
// call the same authenticated REST handlers the API routes use, instead of
// importing repository/db access directly (see ADR 0002: all reads and
// commands go through the backend API boundary).
function apiRequest(requestHeaders: Headers) {
  return new Request("http://internal.local/", { headers: requestHeaders });
}
