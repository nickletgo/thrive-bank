import { cookies, headers } from "next/headers";

import { AuthorizedGuardianCacheScope } from "./authorized-household-cache";
import { TentativeActionSynchronization } from "./tentative-action-synchronization";
import { auth } from "@/server/auth/auth";
import { DEVICE_SESSION_COOKIE } from "./device-session";

export default async function HomeLayout({ children }: LayoutProps<"/home">) {
  const session = await auth.api.getSession({ headers: await headers() });
  const generation = (await cookies()).get(DEVICE_SESSION_COOKIE)?.value ?? null;

  return (
    <>
      {session ? (
        <>
          <meta name={DEVICE_SESSION_COOKIE} content={generation ?? ""} />
          <AuthorizedGuardianCacheScope
            guardianId={session.user.id}
            generation={generation}
          />
          <TentativeActionSynchronization guardianId={session.user.id} />
        </>
      ) : null}
      {children}
    </>
  );
}
