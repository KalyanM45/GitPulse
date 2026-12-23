"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  BarChart3,
  Bug,
  ExternalLink,
  Github,
  LogOut,
  Mail,
  MonitorSmartphone,
  Radio,
  ScrollText,
  Share2,
  UserCheck,
} from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { EmailPrompt } from "@/components/admin/email-prompt";
import { useAuth } from "@/components/auth/auth-provider";
import { AuthLoading, AuthShell, Divider, Field, FormAlert, PasswordInput } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { DevBadge } from "@/components/ui/dev-badge";
import { LogoMark } from "@/components/ui/logo";
import { Input, PageHeading } from "@/components/ui/primitives";
import { adminApi, authApi, authMessage, onConsoleClosed, type ConsoleSession } from "@/lib/auth";
import { BASE_PATH } from "@/lib/base-path";
import { setDisplayTimeZone } from "@/lib/format";
import { cn } from "@/lib/utils";

const SECTIONS = [
  {
    href: "/admin",
    label: "Overview",
    icon: Activity,
    description: "Members, GitHub connections, plans, syncs, and what needs your attention.",
  },
  {
    href: "/admin/live",
    label: "Live",
    icon: Radio,
    description: "What's running right now: people's syncs and the ranks list, with their progress and logs.",
  },
  {
    href: "/admin/errors",
    label: "Errors",
    icon: Bug,
    description: "What went wrong for people: signing in, connecting GitHub, syncs, the API and pages. Every error is kept, fixed or not.",
  },
  {
    href: "/admin/members",
    label: "Members",
    icon: UserCheck,
    description: "Everyone with an account. Open someone to see how their connection and syncs are doing.",
  },
  {
    href: "/admin/emails",
    label: "Emails",
    icon: Mail,
    description: "Write to members, invite people without an account, and follow up on shared pages.",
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
    description:
      "All-time numbers: how many people have accounts, how many use GitPulse, and their total sessions and hours.",
  },
  {
    href: "/admin/tracked",
    label: "Shared",
    icon: Share2,
    description:
      "Track the public GitHub data of people who haven't joined yet, and share it with them: a link plus an access code.",
  },
  {
    href: "/admin/activity",
    label: "Activity",
    icon: ScrollText,
    description: "Everything admins changed: who did it, to whom, when and from where.",
  },
];

const SESSION_KEY = ["admin", "session"] as const;
const ConsoleContext = createContext<ConsoleSession | null>(null);

/** The open console's session. */
export function useConsole(): ConsoleSession {
  const s = useContext(ConsoleContext);
  if (!s) throw new Error("useConsole must be used inside <AdminConsole>");
  return s;
}

/**
 * Lets an admin in once they've signed in to the console itself: being signed in
 * to the app isn't enough (the API checks that too). It stays open for 12 hours.
 */
export function AdminConsole({ children }: { children: ReactNode }) {
  const { status, appUser } = useAuth();
  const qc = useQueryClient();
  const signedIn = status === "authenticated";
  const { data: session, isPending, error, refetch } = useQuery({
    queryKey: SESSION_KEY,
    queryFn: adminApi.session,
    enabled: signedIn,
    staleTime: 5 * 60_000,
  });

  // Ran out, or an admin ended it: back to the sign-in screen.
  useEffect(() => onConsoleClosed(() => qc.setQueryData(SESSION_KEY, null)), [qc]);

  // Kept here: this stays mounted while the sign-in's own steps go by.
  const [problem, setProblem] = useState("");

  if (status === "loading" || (signedIn && isPending)) return <AuthLoading />;
  if (signedIn && error && !session)
    return (
      <AuthShell title="Can't open the console" subtitle="The server didn't answer.">
        <div className="space-y-4">
          <FormAlert>{authMessage(error)}</FormAlert>
          <Button variant="secondary" className="w-full" onClick={() => refetch()}>
            Try again
          </Button>
        </div>
      </AuthShell>
    );
  if (!signedIn || !session)
    return (
      <ConsoleSignIn error={problem} onError={setProblem} onOpen={(s) => qc.setQueryData(SESSION_KEY, s)} />
    );

  // Dates follow the admin's own time zone setting, as in the app.
  setDisplayTimeZone(appUser?.timezone ?? "");
  return (
    <ConsoleContext.Provider value={session}>
      <Frame session={session}>{children}</Frame>
    </ConsoleContext.Provider>
  );
}

function ConsoleSignIn({
  error,
  onError,
  onOpen,
}: {
  error: string;
  onError: (message: string) => void;
  onOpen: (s: ConsoleSession) => void;
}) {
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState<"github" | "password" | null>(null);

  const open = async (how: "github" | "password") => {
    onError("");
    setBusy(how);
    try {
      onOpen(await (how === "github" ? adminApi.openWithGitHub() : adminApi.openWithPassword(identifier, password)));
    } catch (e) {
      onError(authMessage(e, "Couldn't sign in. Please try again."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <AuthShell title="Admin console" subtitle="For the people who run GitPulse. It has its own sign-in, apart from the app.">
      <div className="space-y-4">
        <FormAlert>{error}</FormAlert>
        <Button
          variant="primary"
          className="w-full gap-2"
          onClick={() => open("github")}
          loading={busy === "github"}
          disabled={busy !== null}
        >
          {busy !== "github" && <Github className="size-4" />}
          {busy === "github" ? "Waiting for GitHub…" : "Continue with GitHub"}
        </Button>
        <Divider>or use your password</Divider>
      </div>
      <form
        className="mt-4 space-y-4"
        noValidate
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          void open("password");
        }}
      >
        <Field label="Email" htmlFor="admin-email">
          <Input
            id="admin-email"
            type="email"
            autoComplete="username"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
          />
        </Field>
        <Field label="Password" htmlFor="admin-password">
          <PasswordInput
            id="admin-password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </Field>
        <Button
          type="submit"
          variant="secondary"
          className="w-full"
          loading={busy === "password"}
          disabled={busy !== null || !identifier.trim() || !password}
        >
          Sign in
        </Button>
      </form>
    </AuthShell>
  );
}

function Frame({ session, children }: { session: ConsoleSession; children: ReactNode }) {
  const pathname = usePathname();
  const qc = useQueryClient();
  const [leaving, setLeaving] = useState(false);
  const current =
    SECTIONS.slice(1).find((s) => pathname === s.href || pathname.startsWith(`${s.href}/`)) ?? SECTIONS[0];
  // A page inside a section (one member) has its own heading.
  const inside = pathname !== current.href;

  const leave = async () => {
    setLeaving(true);
    await authApi.signOut();
    qc.removeQueries({ queryKey: ["admin"] });
  };

  return (
    <div data-app-shell className="relative min-h-dvh bg-base lg:pl-60">
      <aside className="border-hairline bg-base max-lg:border-b lg:fixed lg:inset-y-0 lg:left-0 lg:z-30 lg:flex lg:w-60 lg:flex-col lg:border-r">
        <div className="flex h-14 shrink-0 items-center gap-2.5 px-5">
          <LogoMark />
          <span className="text-[14px] font-semibold text-ink">GitPulse</span>
          <span className="rounded-[4px] border border-hairline-strong px-1 py-px font-mono text-[10px] font-medium text-ink-3">
            ADMIN
          </span>
          <span className="ml-auto">
            <DevBadge />
          </span>
        </div>
        <nav aria-label="Admin sections" className="flex gap-px overflow-x-auto px-3 pb-2 lg:flex-col lg:pt-2">
          {SECTIONS.map((s) => (
            <Link
              key={s.href}
              href={s.href}
              aria-current={s === current ? "page" : undefined}
              className={cn(
                "flex h-8 shrink-0 items-center gap-2.5 rounded-[6px] px-2.5 text-[13px] font-medium transition-colors",
                s === current ? "bg-white/[0.07] text-ink" : "text-ink-2 hover:bg-white/[0.04] hover:text-ink",
              )}
            >
              <s.icon className={cn("size-4 shrink-0", s === current ? "text-indigo-lift" : "text-ink-3")} />
              {s.label}
            </Link>
          ))}
        </nav>
        <div className="flex items-center gap-1 border-hairline px-3 py-2 max-lg:border-t lg:mt-auto lg:border-t lg:py-3">
          <span className="min-w-0 flex-1 truncate px-2.5 text-[12px] text-ink-3" title={session.email}>
            {session.email}
          </span>
          <Button asChild variant="ghost" size="icon" className="size-8">
            <a href={session.app_url || BASE_PATH || "/"} aria-label="Open GitPulse" title="Open GitPulse">
              <ExternalLink className="size-4" />
            </a>
          </Button>
          <Button
            variant="ghost"
            size="icon"
            className="size-8"
            onClick={leave}
            loading={leaving}
            aria-label="Sign out"
            title="Sign out"
          >
            {!leaving && <LogOut className="size-4" />}
          </Button>
        </div>
      </aside>

      <main id="main" className="px-5 py-8 lg:px-8 lg:py-10">
        <div className="mx-auto max-w-7xl space-y-8">
          {!inside && <PageHeading title={current.label} description={current.description} aside={current.href === "/admin/emails" && <EmailPrompt />} />}
          {children}
        </div>
      </main>
    </div>
  );
}
