"use client";

import { useLinkStatus } from "next/link";
import { createPortal } from "react-dom";

export function TabLoading({
  destination,
  current,
}: {
  destination: "Home" | "History" | "Manage" | "Catalog" | "Child Profiles";
  current: boolean;
}) {
  const { pending } = useLinkStatus();
  if (!pending || current) return null;

  return createPortal(
    <div
      aria-label={`Loading ${destination}`}
      className="tab-loading"
      role="status"
    >
      <span aria-hidden="true" className="tab-loading-spinner" />
      <p>Loading {destination}...</p>
    </div>,
    document.body,
  );
}
