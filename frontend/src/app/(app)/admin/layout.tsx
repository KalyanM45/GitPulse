"use client";

import { Activity, BarChart3, MonitorSmartphone, Share2, ShieldCheck, UserCheck } from "lucide-react";
import { motion } from "framer-motion";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { EmptyState, PageHeading } from "@/components/ui/primitives";
import { cn } from "@/lib/utils";

const SECTIONS = [
  {
    href: "/admin",
    label: "Overview",
    icon: Activity,
    description: "Members, GitHub connections, plans, syncs, and what needs your attention.",
  },
  {
    href: "/admin/sessions",
    label: "Sessions",
    icon: MonitorSmartphone,
    description: "Who's online, when people were last seen, how much they use GitPulse, and every signed-in device.",
  },
  {
    href: "/admin/metrics",
    label: "Metrics",
    icon: BarChart3,
    description: "All-time numbers: how many people have accounts, how many use GitPulse, and their total sessions and hours.",
  },
  {
    href: "/admin/access",
    label: "Members",
    icon: UserCheck,
    description: "Everyone with an account: give a plan, reset a password or sign someone out.",
  },
  {
    href: "/admin/tracked",
    label: "Shared",
    icon: Share2,
    description:
      "Track the public GitHub data of people who haven't joined yet, and share it with them: a link plus an access code.",
  },
];

/** The admin console: Overview, Sessions, Metrics and Members, behind one admin check. */
export default function AdminLayout({ children }: { children: ReactNode }) {
  const { appUser } = useAuth();
  const pathname = usePathname();

  if (!appUser?.is_admin) {
    return (
      <EmptyState
        icon={<ShieldCheck className="size-6" />}
        title="Admins only"
        description="This area is for the people who run GitPulse."
      />
    );
  }

  const current =
    SECTIONS.slice(1).find((s) => pathname === s.href || pathname.startsWith(`${s.href}/`)) ?? SECTIONS[0];

  return (
    <div className="space-y-8">
      <PageHeading title={`Admin · ${current.label}`} description={current.description} />
      <nav
        aria-label="Admin sections"
        className="inline-flex flex-wrap gap-1 rounded-xl border border-hairline bg-glass p-1 backdrop-blur-xl"
      >
        {SECTIONS.map(({ href, label, icon: Icon }) => {
          const active = current.href === href;
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "relative flex items-center gap-2 rounded-lg px-3.5 py-2 text-[13px] font-medium transition-colors",
                "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift",
                active ? "text-ink" : "text-ink-3 hover:text-ink-2",
              )}
            >
              {active && (
                <motion.span
                  layoutId="admin-tab"
                  transition={{ type: "spring", stiffness: 380, damping: 32 }}
                  className="absolute inset-0 -z-10 rounded-lg border border-hairline-strong bg-white/[0.06]"
                />
              )}
              <Icon className={cn("size-4", active ? "text-indigo-lift" : "")} />
              {label}
            </Link>
          );
        })}
      </nav>
      {children}
    </div>
  );
}
