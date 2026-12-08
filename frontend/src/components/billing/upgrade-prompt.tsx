"use client";

import { Check, Mail, Sparkles } from "lucide-react";
import Link from "next/link";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import { Badge } from "@/components/ui/primitives";
import type { AppUser, Billing } from "@/lib/auth";
import { audienceHours, PLAN_NAMES, planFeatures, UPGRADE_PROMPT_KEY } from "@/lib/plans";

type Ctx = { open: () => void; canUpgrade: boolean };
const UpgradeContext = createContext<Ctx>({ open: () => {}, canUpgrade: false });

/** Opens the Upgrade dialog (the topbar's Upgrade button). No-op outside the app. */
export const useUpgrade = () => useContext(UpgradeContext);

/**
 * The Upgrade dialog, and when it opens on its own: once, the first time a Free
 * user signs in on this browser. After that only from the Upgrade button.
 */
export function UpgradeProvider({ children }: { children: ReactNode }) {
  const { appUser } = useAuth();
  const [isOpen, setOpen] = useState(false);
  const billing = appUser?.billing;
  const canUpgrade = !!billing && billing.plan !== "pro_max";

  useEffect(() => {
    if (!appUser || billing?.plan !== "free") return;
    const key = UPGRADE_PROMPT_KEY + appUser.id;
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, new Date().toISOString());
    // Let the dashboard paint first, so the dialog doesn't land on a blank page.
    const t = setTimeout(() => setOpen(true), 1200);
    return () => clearTimeout(t);
  }, [appUser, billing?.plan]);

  const open = useCallback(() => setOpen(true), []);
  const value = useMemo(() => ({ open, canUpgrade }), [open, canUpgrade]);

  return (
    <UpgradeContext.Provider value={value}>
      {children}
      {appUser && billing && (
        <Dialog open={isOpen} onOpenChange={setOpen}>
          <DialogContent
            title={billing.enabled ? "Upgrade your plan" : "Get more from GitPulse"}
            description={`You're on ${PLAN_NAMES[billing.plan]}.`}
            className="w-[min(94vw,30rem)]"
          >
            {billing.enabled ? (
              <OnSale billing={billing} close={() => setOpen(false)} />
            ) : (
              <ComingSoon user={appUser} billing={billing} close={() => setOpen(false)} />
            )}
          </DialogContent>
        </Dialog>
      )}
    </UpgradeContext.Provider>
  );
}

function Features({ items }: { items: string[] }) {
  return (
    <ul className="space-y-2">
      {items.map((f) => (
        <li key={f} className="flex items-start gap-2 text-[13px] text-ink-2">
          <Check className="mt-0.5 size-3.5 shrink-0 text-indigo-lift" />
          {f}
        </li>
      ))}
    </ul>
  );
}

/** Billing on: what Pro adds, and the way to the Billing page. */
function OnSale({ billing, close }: { billing: Billing; close: () => void }) {
  const f = planFeatures(billing);
  return (
    <div className="space-y-5 px-6 py-5">
      <Features items={(billing.plan === "pro" ? f.pro_max : f.pro).filter((x) => !x.startsWith("Everything in"))} />
      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={close}>
          Maybe later
        </Button>
        <Button asChild variant="primary" size="sm">
          <Link href="/billing" onClick={close}>
            See plans
          </Link>
        </Button>
      </div>
    </div>
  );
}

/** Billing off: paid plans are being built; ask for early access by email. */
function ComingSoon({ user, billing, close }: { user: AppUser; billing: Billing; close: () => void }) {
  const f = planFeatures(billing);
  const email = billing.contact_email;
  const login = user.github.login;
  const mailto = email
    ? `mailto:${email}?subject=${encodeURIComponent("GitPulse early access request")}&body=${encodeURIComponent(
        `Hi,\n\nI'd like early access to GitPulse Pro / Pro Max.\n\nGitHub account: ${
          login ? "@" + login : "(not connected)"
        }\nWhat I'd use it for:\n\nThanks!`,
      )}`
    : null;

  return (
    <div className="space-y-5 px-6 py-5">
      <div className="rounded-xl border border-hairline bg-white/[0.02] px-4 py-3">
        <div className="text-[12px] font-medium tracking-wide text-ink-3 uppercase">Your plan</div>
        <p className="mt-1 text-[13px] text-ink-2">
          {`${PLAN_NAMES[billing.plan]}: followers & following are checked every ${audienceHours(billing)} hours, and repositories sync every ${billing.plans[billing.plan].sync_every_hours} hours.`}
          {billing.plan === "free" &&
            billing.plans.free.manual_syncs != null &&
            ` “Sync now” up to ${billing.plans.free.manual_syncs} times a week.`}
        </p>
      </div>

      <div>
        <div className="mb-2.5 flex items-center gap-2">
          <Sparkles className="size-4 text-indigo-lift" />
          <span className="text-[13.5px] font-medium text-ink">Pro and Pro Max</span>
          <Badge tone="brand">Coming soon</Badge>
        </div>
        <Features items={f.pro_max.filter((x) => !x.startsWith("Everything in"))} />
      </div>

      <p className="text-[13px] leading-relaxed text-ink-3">
        Paid plans are still in development. If you need fresher data in the meantime, request early access
        {email ? (
          <>
            {" "}at{" "}
            <a href={mailto!} className="text-indigo-lift hover:underline">
              {email}
            </a>
          </>
        ) : null}{" "}
        and we&apos;ll set you up.
      </p>

      <div className="flex justify-end gap-2">
        <Button variant="ghost" size="sm" onClick={close}>
          Maybe later
        </Button>
        {mailto && (
          <Button asChild variant="primary" size="sm" className="gap-1.5">
            <a href={mailto} onClick={close}>
              <Mail className="size-3.5" /> Request early access
            </a>
          </Button>
        )}
      </div>
    </div>
  );
}
