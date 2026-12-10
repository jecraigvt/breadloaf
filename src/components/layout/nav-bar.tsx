"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { IdentityGate } from "@/components/layout/identity-gate";

const navItems = [
  {
    href: "/",
    label: "Hub",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M3 11l9-8 9 8v10a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z" />
      </svg>
    ),
  },
  {
    href: "/assistant",
    label: "Bucky",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M4 5h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 4V7a2 2 0 0 1 2-2z" />
        <path d="M8 10h8M8 14h5" />
      </svg>
    ),
  },
  {
    href: "/documents",
    label: "Archive",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
        <path d="M8 12h8M8 16h5" />
      </svg>
    ),
  },
  {
    href: "/calendar",
    label: "Visits",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="3" y="5" width="18" height="16" rx="1" />
        <path d="M8 3v4M16 3v4M3 10h18" />
      </svg>
    ),
  },
  {
    href: "/more",
    label: "Tools",
    icon: (
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
        <path d="M4 4h12a3 3 0 0 1 3 3v14H7a3 3 0 0 1-3-3z" />
        <path d="M4 18a3 3 0 0 1 3-3h12" />
      </svg>
    ),
  },
];

const ARCHIVE_PATHS = ["/documents", "/upload", "/history", "/narrate", "/mail-room"];
const TOOLS_PATHS = [
  "/more",
  "/family",
  "/maintenance",
  "/expenses",
  "/accounts",
  "/grocery",
  "/pantry",
  "/checklists",
  "/dinners",
  "/bulletin",
  "/guide",
  "/emergency",
  "/weather",
  "/access",
];

export function NavBar() {
  const pathname = usePathname();

  if (pathname.startsWith("/login") || pathname.startsWith("/smoothproof")) {
    return null;
  }

  return (
    <div className="nav-chrome">
      <IdentityGate />
      <nav className="nav-bottom" aria-label="Main navigation">
        {navItems.map((item) => {
          const isActive =
            item.href === "/"
              ? pathname === "/"
              : item.href === "/assistant"
                ? pathname.startsWith("/assistant") || pathname.startsWith("/bucky")
                : item.href === "/documents"
                  ? ARCHIVE_PATHS.some((path) => pathname.startsWith(path))
                  : item.href === "/calendar"
                    ? pathname.startsWith("/calendar") || pathname.startsWith("/stays")
                    : TOOLS_PATHS.some((path) => pathname.startsWith(path));

          return (
            <Link
              key={item.href}
              href={item.href}
              className={`nav-item ${isActive ? "active" : ""}`}
              aria-current={isActive ? "page" : undefined}
            >
              {item.icon}
              <span>{item.label}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
