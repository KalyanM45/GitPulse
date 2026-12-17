"use client";

import { AnimatePresence, motion } from "framer-motion";
import {
  ArrowUpRight,
  BookMarked,
  ChevronsUpDown,
  CreditCard,
  Github,
  LayoutDashboard,
  LogOut,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import Image from "next/image";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { ReportIssue } from "@/components/feedback/report-issue";
import { DevBadge } from "@/components/ui/dev-badge";
import { LogoMark } from "@/components/ui/logo";
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger, Tooltip } from "@/components/ui/overlays";
import { Skeleton } from "@/components/ui/primitives";
import { comma, compact, sizedAvatar } from "@/lib/format";
import { useAttention, useFollowerStats, useProfile, useReposOverview } from "@/lib/hooks";
import { useBasePath } from "@/lib/paths";
import { cn } from "@/lib/utils";

/**
 * The sidebar, laid out the way most analytics tools now do it (PostHog, Linear,
 * Vercel): whose data this is at the top, a short list grouped by task, the
 * account pages in their own group, and a quiet footer. Every number on it is a
 * real total from the last sync; nothing is shown before it loads.
 */

type Item = {
  href: string;
  label: string;
  icon: typeof Users;
  /** Small trailing figure (a total) or tag. */
  meta?: React.ReactNode;
};

/* ── Pieces ─────────────────────────────────────────────────────────────────── */

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <p className="px-2.5 pt-5 pb-1.5 font-mono text-[10.5px] font-medium tracking-[0.04em] text-ink-3 uppercase">
      {children}
    </p>
  );
}

function NavLink({ item, onNavigate }: { item: Item; onNavigate?: () => void }) {
  const pathname = usePathname();
  const { href, label, icon: Icon, meta } = item;
  const active = pathname === href || pathname.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group relative flex h-8 items-center gap-2.5 rounded-[6px] px-2.5",
        "text-[13px] font-medium transition-colors duration-150",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift",
        active ? "text-ink" : "text-ink-2 hover:bg-white/[0.04] hover:text-ink",
      )}
    >
      {/* The pill slides between items instead of fading. */}
      {active && (
        <motion.span
          layoutId="nav-active"
          transition={{ type: "spring", stiffness: 380, damping: 32 }}
          className="absolute inset-0 -z-10 rounded-[6px] bg-white/[0.07]"
        >
          <span className="absolute top-1/2 left-0 h-4 w-[2px] -translate-y-1/2 rounded-full bg-indigo-2" />
        </motion.span>
      )}
      <Icon
        className={cn(
          "size-4 shrink-0 transition-colors",
          active ? "text-indigo-lift" : "text-ink-3 group-hover:text-ink-2",
        )}
      />
      <span className="truncate">{label}</span>
      {meta != null && <span className="ml-auto">{meta}</span>}
    </Link>
  );
}

function Figure({ value, title }: { value: number | undefined; title: string }) {
  if (value === undefined) return null;
  return (
    <span title={title} className="figure font-mono text-[11px] text-ink-3">
      {compact(value)}
    </span>
  );
}

/** Issues and pull requests waiting on a reply from you: the one count worth a colour. */
function Waiting() {
  const { data } = useAttention();
  const n = data?.totals.waiting ?? 0;
  if (!n) return null;
  return (
    <span
      title={`${comma(n)} waiting on a reply from you`}
      className="figure rounded-[4px] bg-indigo-2/15 px-1.5 py-px font-mono text-[10.5px] font-medium text-indigo-lift"
    >
      {n > 99 ? "99+" : n}
    </span>
  );
}

function Tag({ children }: { children: React.ReactNode }) {
  return (
    <span className="rounded-[4px] border border-hairline-strong px-1 py-px font-mono text-[10px] font-medium text-ink-3">
      {children}
    </span>
  );
}

/* ── Whose data this is ─────────────────────────────────────────────────────── */

function Account() {
  const { data: p, isLoading } = useProfile();
  const { signOut } = useAuth();
  const base = useBasePath();
  const router = useRouter();

  if (isLoading || !p) {
    return (
      <div className="flex h-11 items-center gap-2.5 px-2.5">
        <Skeleton className="size-7 rounded-full" />
        <div className="flex-1 space-y-1.5">
          <Skeleton className="h-3 w-24" />
          <Skeleton className="h-2.5 w-16" />
        </div>
      </div>
    );
  }

  const body = (
    <>
      <Image
        src={sizedAvatar(p.avatar_url, 56)}
        alt=""
        width={28}
        height={28}
        className="size-7 shrink-0 rounded-full ring-1 ring-hairline-strong"
        unoptimized
      />
      <span className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[13px] leading-tight font-medium text-ink">{p.name || p.login}</span>
        <span className="block truncate text-[11.5px] leading-tight text-ink-3">
          @{p.login}
          {base && <span className="text-ink-3"> · {base === "/demo" ? "Demo" : "Shared"}</span>}
        </span>
      </span>
    </>
  );

  // Demo and shared pages: someone else's account, nothing to manage.
  if (base) {
    return (
      <a
        href={p.html_url}
        target="_blank"
        rel="noopener noreferrer"
        className="flex h-11 items-center gap-2.5 rounded-[6px] px-2.5 transition-colors hover:bg-white/[0.04]"
      >
        {body}
        <ArrowUpRight className="size-3.5 shrink-0 text-ink-3" />
      </a>
    );
  }

  return (
    <Dropdown>
      <DropdownTrigger
        className={cn(
          "flex h-11 w-full items-center gap-2.5 rounded-[6px] px-2.5 transition-colors",
          "hover:bg-white/[0.04] data-[state=open]:bg-white/[0.06]",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift",
        )}
        aria-label="Account menu"
      >
        {body}
        <ChevronsUpDown className="size-3.5 shrink-0 text-ink-3" />
      </DropdownTrigger>
      <DropdownContent align="start">
        <DropdownItem onSelect={() => window.open(p.html_url, "_blank", "noopener,noreferrer")}>
          <span className="flex items-center gap-2.5">
            <Github className="size-3.5" />
            GitHub profile
          </span>
          <ArrowUpRight className="size-3.5 text-ink-3" />
        </DropdownItem>
        <DropdownItem onSelect={() => router.push("/settings")}>
          <span className="flex items-center gap-2.5">
            <Settings className="size-3.5" />
            Settings
          </span>
        </DropdownItem>
        <div className="my-1 h-px bg-hairline" />
        <DropdownItem onSelect={() => signOut()}>
          <span className="flex items-center gap-2.5">
            <LogOut className="size-3.5" />
            Sign out
          </span>
        </DropdownItem>
      </DropdownContent>
    </Dropdown>
  );
}

/* ── Year in Pulse ──────────────────────────────────────────────────────────
   A seasonal feature, so it isn't a permanent list item with a "New" tag: it's
   one card above the footer. In December and January it says the recap is ready;
   the rest of the year it's the year so far. */

function PulseCard({ onNavigate }: { onNavigate?: () => void }) {
  const base = useBasePath();
  const pathname = usePathname();
  const href = `${base}/pulse`;
  const active = pathname.startsWith(href);
  const now = new Date();
  const month = now.getMonth();
  const recap = month === 11 || month === 0;
  const year = month === 0 ? now.getFullYear() - 1 : now.getFullYear();

  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? "page" : undefined}
      className={cn(
        "group block rounded-[8px] border p-3 transition-colors",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift",
        active
          ? "border-indigo-2/50 bg-indigo-2/[0.08]"
          : "border-hairline bg-surface hover:border-hairline-strong",
      )}
    >
      <div className="flex items-center gap-2">
        <Sparkles className="size-3.5 text-indigo-lift" />
        <span className="text-[12.5px] font-medium text-ink">Year in Pulse</span>
        <span className="ml-auto font-mono text-[10.5px] text-ink-3">{year}</span>
      </div>
      <p className="mt-1.5 text-[11.5px] leading-snug text-ink-3">
        {recap ? `Your ${year} recap is ready: a one-minute video to share.` : `Your ${year} so far, as a video to share.`}
      </p>
      <span className="mt-2 inline-flex items-center gap-1 text-[11.5px] font-medium text-indigo-lift">
        {recap ? "Watch it" : "Open"}
        <ArrowUpRight className="size-3 transition-transform group-hover:translate-x-px group-hover:-translate-y-px" />
      </span>
    </Link>
  );
}

/* ── Whole panel ────────────────────────────────────────────────────────────── */

function Panel({ onNavigate, onClose }: { onNavigate?: () => void; onClose?: () => void }) {
  const { appUser } = useAuth();
  const base = useBasePath();
  const followers = useFollowerStats();
  const repos = useReposOverview();

  const analytics: Item[] = [
    { href: "/dashboard", label: "Overview", icon: LayoutDashboard, meta: <Waiting /> },
    {
      href: "/audience",
      label: "Audience",
      icon: Users,
      meta: <Figure value={followers.data?.total_followers} title="Followers" />,
    },
    {
      href: "/repositories",
      label: "Repositories",
      icon: BookMarked,
      meta: <Figure value={repos.data?.total_repos} title="Repositories" />,
    },
  ].map((i) => ({ ...i, href: `${base}${i.href}` }));

  // Account pages: signed-in users only, never in the demo or on a shared page.
  const account: Item[] =
    base || !appUser
      ? []
      : [
          { href: "/settings", label: "Settings", icon: Settings },
          appUser.billing?.enabled
            ? { href: "/billing", label: "Billing", icon: CreditCard }
            : { href: "/billing", label: "Plans", icon: CreditCard, meta: <Tag>Soon</Tag> },
          ...(appUser.is_admin ? [{ href: "/admin", label: "Admin", icon: ShieldCheck }] : []),
        ];

  return (
    <>
      <div className="flex h-14 shrink-0 items-center justify-between pr-3">
        <Link href="/" className="flex items-center gap-2.5 px-5" aria-label="GitPulse home">
          <LogoMark />
          <span className="text-[14px] font-semibold text-ink">GitPulse</span>
          <DevBadge />
        </Link>
        {onClose && (
          <button
            onClick={onClose}
            aria-label="Close navigation"
            className="flex size-8 items-center justify-center rounded-[6px] text-ink-3 transition hover:bg-elevated hover:text-ink"
          >
            <X className="size-4" />
          </button>
        )}
      </div>

      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 pb-3">
        <div className="border-b border-hairline pb-3">
          <Account />
        </div>

        <nav aria-label="Primary">
          <SectionLabel>Analytics</SectionLabel>
          <div className="flex flex-col gap-px">
            {analytics.map((item) => (
              <NavLink key={item.href} item={item} onNavigate={onNavigate} />
            ))}
          </div>

          {account.length > 0 && (
            <>
              <SectionLabel>Account</SectionLabel>
              <div className="flex flex-col gap-px">
                {account.map((item) => (
                  <NavLink key={item.href} item={item} onNavigate={onNavigate} />
                ))}
              </div>
            </>
          )}
        </nav>

        <div className="mt-auto pt-6">
          <PulseCard onNavigate={onNavigate} />

          <div className="mt-3 flex items-center gap-1 border-t border-hairline pt-3">
            {/* Not in the demo or on a shared page: visitors there have no account to post with. */}
            {!base && <ReportIssue />}
            <Tooltip content="GitPulse is open source">
              <a
                href="https://github.com/KalyanM45/GitPulse"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="GitPulse source code on GitHub"
                className="ml-auto flex size-8 items-center justify-center rounded-[6px] text-ink-3 transition-colors hover:bg-white/[0.04] hover:text-ink"
              >
                <Github className="size-4" />
              </a>
            </Tooltip>
          </div>
        </div>
      </div>
    </>
  );
}

export function Sidebar() {
  return (
    <aside className="fixed inset-y-0 left-0 z-30 hidden w-60 flex-col border-r border-hairline bg-base lg:flex">
      <Panel />
    </aside>
  );
}

/** Mobile drawer version of the same panel. */
export function MobileSidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  // Lock the page behind the drawer; restore on close.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    // Widened past the breakpoint (rotating a tablet): the drawer is hidden by
    // CSS there, so close it, or the page would stay scroll-locked behind nothing.
    const desktop = window.matchMedia("(min-width: 1024px)");
    const onWide = (e: MediaQueryListEvent) => e.matches && onClose();
    desktop.addEventListener("change", onWide);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
      desktop.removeEventListener("change", onWide);
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.2 }}
            onClick={onClose}
            className="fixed inset-0 z-40 bg-black/60 lg:hidden"
          />
          <motion.aside
            initial={{ x: "-100%" }}
            animate={{ x: 0 }}
            exit={{ x: "-100%" }}
            transition={{ type: "spring", stiffness: 300, damping: 34 }}
            className="fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-hairline bg-base lg:hidden"
          >
            {/* The drawer stays open under the report dialog: closing it would unmount the form. */}
            <Panel onNavigate={onClose} onClose={onClose} />
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}
