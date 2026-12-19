"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Layers3,
  Send,
  UsersRound,
  LogOut,
  ChevronRight,
  ChevronDown,
  ShieldCheck,
  Settings,
  Database,
  Mail,
  GitBranch,
} from "lucide-react";
import { api } from "./common";
const primaryLinks = [
  ["/audiences", "Audiences", UsersRound],
  ["/campaigns", "Campaigns", Send],
  ["/journeys", "Journeys", GitBranch],
] as const;

type NavGroup = {
  label: string;
  icon: typeof Database;
  links: readonly (readonly [string, string])[];
};

function navGroups(role: "admin" | "member"): NavGroup[] {
  return [
    {
      label: "Audience data",
      icon: Database,
      links: [
        ["/contacts", "Contacts"],
        ["/events", "Funraisin events"],
        ["/lists", "Constant Contact lists"],
        ["/activity", "Pull history"],
      ],
    },
    {
      label: "Email tools",
      icon: Mail,
      links: [
        ["/templates", "Email templates"],
        ["/footers", "Email footers"],
        ["/archive", "Email archive"],
      ],
    },
    {
      label: "Contact controls",
      icon: ShieldCheck,
      links: [
        ["/preferences", "Preferences"],
        ["/suppressions", "Suppressions"],
        ["/resubscriptions", "Resubscriptions"],
      ],
    },
    {
      label: "Workspace",
      icon: Settings,
      links:
        role === "admin"
          ? [
              ["/users", "Users"],
              ["/connections", "Connections"],
              ["/settings", "Settings"],
              ["/account", "Account"],
            ]
          : [["/account", "Account"]],
    },
  ];
}

export function Shell({
  children,
  email,
  name = "",
  role = "admin",
}: {
  children: React.ReactNode;
  email: string;
  name?: string;
  role?: "admin" | "member";
}) {
  const pathname = usePathname();
  const groups = navGroups(role);
  const displayLabel = name.trim() || email;
  const avatarLetter = (name.trim() || email)[0]?.toUpperCase() || "?";

  async function handleSignOut() {
    try {
      await api("auth/logout", "POST");
    } finally {
      window.location.assign("/login");
    }
  }

  return (
    <div className="workspace">
      <aside className="sidebar">
        <div className="sidebar-header">
          <Link href="/audiences" className="brand">
            <span className="brand-symbol">
              <Layers3 size={22} />
            </span>
            <span>
              Mito<span className="brand-light">News</span>
            </span>
          </Link>
          <button
            className="mobile-signout"
            aria-label="Sign out"
            onClick={() => void handleSignOut()}
          >
            <LogOut size={15} />
          </button>
        </div>
        <nav key={pathname} aria-label="Main navigation">
          {primaryLinks.map(([href, label, Icon]) => (
            <Link
              key={href}
              href={href}
              className={pathname.startsWith(href) ? "active" : ""}
              aria-current={pathname.startsWith(href) ? "page" : undefined}
            >
              <Icon size={18} />
              {label}
              {pathname.startsWith(href) && (
                <ChevronRight size={15} className="nav-arrow" />
              )}
            </Link>
          ))}
          <div className="nav-divider" aria-hidden="true" />
          {groups.map(({ label, icon: Icon, links }) => {
            const active = links.some(([href]) => pathname.startsWith(href));
            return (
              <details key={label} name="sidebar-groups" open={active}>
                <summary className={active ? "active" : ""}>
                  <Icon size={18} />
                  {label}
                  <ChevronDown size={15} className="nav-arrow" />
                </summary>
                <div className="nav-submenu">
                  {links.map(([href, itemLabel]) => (
                    <Link
                      key={href}
                      href={href}
                      className={pathname.startsWith(href) ? "active" : ""}
                      aria-current={
                        pathname.startsWith(href) ? "page" : undefined
                      }
                    >
                      {itemLabel}
                    </Link>
                  ))}
                </div>
              </details>
            );
          })}
        </nav>
        <div className="sidebar-bottom">
          <div className="sidebar-account">
            <Link href="/account" className="sidebar-account-link">
              <span className="avatar">{avatarLetter}</span>
              <span className="sidebar-account-meta">
                <span>{displayLabel}</span>
                <small>{role === "admin" ? "Admin" : "Member"}</small>
              </span>
            </Link>
            <button
              className="signout-icon"
              aria-label="Sign out"
              title="Sign out"
              onClick={() => void handleSignOut()}
            >
              <LogOut size={16} />
            </button>
          </div>
        </div>
      </aside>
      <div className="main-shell">
        <main className="main-content">{children}</main>
      </div>
    </div>
  );
}
