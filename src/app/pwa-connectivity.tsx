"use client";

import { useSyncExternalStore } from "react";

function subscribe(listener: () => void) {
  window.addEventListener("online", listener);
  window.addEventListener("offline", listener);
  return () => {
    window.removeEventListener("online", listener);
    window.removeEventListener("offline", listener);
  };
}

export function PwaConnectivity() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  return online ? null : (
    <p className="pwa-connectivity" role="status">
      Offline. Only a previously saved Household can open.
      New writes stay Tentative Actions, separate from Available Stars, until accepted.
      Return to the app or reconnect to synchronize.
    </p>
  );
}
