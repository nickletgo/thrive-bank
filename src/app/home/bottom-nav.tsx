type BottomNavProps = {
  active: "home" | "history" | "manage";
  householdId: string;
  manageRoot?: boolean;
};

// Fixed bottom navigation, per DESIGN.md: "Fixed bottom navigation after multiple major
// destinations exist." Server-rendered so it works without client JS.
export function BottomNav({
  active,
  householdId,
  manageRoot = true,
}: BottomNavProps) {
  return (
    <nav aria-label="Primary navigation" className="bottom-nav">
      <Link
        aria-current={active === "home" ? "page" : undefined}
        className={active === "home" ? "nav-item active" : "nav-item"}
        href={`/home?household=${householdId}`}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <path d="M3 10.5 12 3l9 7.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 19.5v-9Z" />
          <path d="M9 21v-7h6v7" />
        </svg>
        <span>Home</span>
        <TabLoading destination="Home" current={active === "home"} />
      </Link>
      <Link
        aria-current={active === "history" ? "page" : undefined}
        className={active === "history" ? "nav-item active" : "nav-item"}
        href={`/home/history?household=${householdId}`}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <path d="M4 4v5h5" />
          <path d="M5.6 17.8A9 9 0 1 0 4 9" />
          <path d="M12 7v5l3 2" />
        </svg>
        <span>History</span>
        <TabLoading destination="History" current={active === "history"} />
      </Link>
      <Link
        aria-current={active === "manage" ? "page" : undefined}
        className={active === "manage" ? "nav-item active" : "nav-item"}
        href={`/home?household=${householdId}&tab=manage`}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <path d="M4 6h16M4 12h16M4 18h16" />
          <circle cx="9" cy="6" r="2" />
          <circle cx="15" cy="12" r="2" />
          <circle cx="9" cy="18" r="2" />
        </svg>
        <span>Manage</span>
        <TabLoading
          destination="Manage"
          current={active === "manage" && manageRoot}
        />
      </Link>
    </nav>
  );
}
import Link from "next/link";
import { TabLoading } from "./tab-loading";
