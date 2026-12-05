"use client";

import { useEffect } from "react";

import { interruptGuardianSynchronization, synchronizeGuardianQueues } from "./tentative-action-queue";

export function TentativeActionSynchronization({
  guardianId,
}: {
  guardianId: string;
}) {
  useEffect(() => {
    const synchronize = (event?: Event) => {
      if (event) interruptGuardianSynchronization(guardianId, event);
      void synchronizeGuardianQueues(guardianId)
        .catch((error) => {
          console.error(
            error instanceof Error
              ? error.message
              : "Tentative Actions could not be synchronized.",
          );
        });
    };
    const onVisibility = (event: Event) => {
      if (document.visibilityState === "visible") {
        synchronize(event);
      }
    };
    const onOffline = (event: Event) => interruptGuardianSynchronization(guardianId, event);

    synchronize();
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", synchronize);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", synchronize);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [guardianId]);

  return null;
}
