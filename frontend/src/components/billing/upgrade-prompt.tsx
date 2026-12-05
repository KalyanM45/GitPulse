"use client";

import { AnimatePresence, motion } from "framer-motion";
import { Check, ChevronDown, Sparkles, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/primitives";
import { planFeatures, UPGRADE_PROMPT_KEY } from "@/lib/plans";

type View = "open" | "minimized" | "closed";

/**
 * Free users see this card once per sign-in. It never blocks the page: no
 * overlay, it can be minimized to a small button or closed for the session.
 */
export function UpgradePrompt() {
  const { appUser } = useAuth();
  const [view, setView] = useState<View | null>(null);
  const key = appUser ? UPGRADE_PROMPT_KEY + appUser.id : null;

  useEffect(() => {
    if (!key) return;
    const saved = sessionStorage.getItem(key);
    setView(saved === "minimized" || saved === "closed" ? saved : "open");
  }, [key]);

  const billing = appUser?.billing;
  if (!key || !billing?.enabled || billing.plan !== "free" || !view || view === "closed") return null;

  const change = (v: View) => {
    sessionStorage.setItem(key, v);
    setView(v);
  };
  const { pro } = planFeatures(billing);

  return (
    <div className="fixed right-4 bottom-4 z-40 sm:right-6 sm:bottom-6">
      <AnimatePresence mode="wait" initial={false}>
        {view === "minimized" ? (
          <motion.div
            key="pill"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 8 }}
            className="flex items-center gap-1 rounded-full border border-hairline bg-base/90 p-1 shadow-xl backdrop-blur-xl"
          >
            <Button variant="primary" size="sm" className="gap-1.5 rounded-full" onClick={() => change("open")}>
              <Sparkles className="size-3.5" /> Upgrade to Pro
            </Button>
            <button
              type="button"
              aria-label="Close"
              onClick={() => change("closed")}
              className="rounded-full p-1.5 text-ink-3 hover:bg-glass hover:text-ink"
            >
              <X className="size-3.5" />
            </button>
          </motion.div>
        ) : (
          <motion.section
            key="card"
            role="dialog"
            aria-label="Upgrade to GitPulse Pro"
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 12 }}
            transition={{ duration: 0.3, ease: [0.16, 1, 0.3, 1] }}
            className="w-[min(380px,calc(100vw-2rem))] rounded-2xl border border-hairline bg-base/95 shadow-2xl backdrop-blur-xl"
          >
            <header className="flex items-start justify-between gap-3 px-5 pt-5">
              <div>
                <div className="flex items-center gap-2 text-[15px] font-semibold text-ink">
                  <Sparkles className="size-4 text-indigo-lift" /> Upgrade to Pro
                </div>
                <p className="mt-1 text-[12.5px] text-ink-3">
                  You&apos;re on Free: data refreshes every other day, and there&apos;s no &ldquo;Sync now&rdquo;.
                </p>
              </div>
              <div className="flex shrink-0 gap-0.5">
                <button
                  type="button"
                  aria-label="Minimize"
                  onClick={() => change("minimized")}
                  className="rounded-md p-1.5 text-ink-3 hover:bg-glass hover:text-ink"
                >
                  <ChevronDown className="size-4" />
                </button>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => change("closed")}
                  className="rounded-md p-1.5 text-ink-3 hover:bg-glass hover:text-ink"
                >
                  <X className="size-4" />
                </button>
              </div>
            </header>

            <ul className="space-y-2 px-5 pt-4">
              {pro.map((f) => (
                <li key={f} className="flex items-start gap-2 text-[13px] text-ink-2">
                  <Check className="mt-0.5 size-3.5 shrink-0 text-indigo-lift" />
                  {f}
                </li>
              ))}
            </ul>

            <div className="space-y-2 px-5 pt-4">
              {billing.providers.map((p) => (
                <div key={p.id} className="flex items-center justify-between gap-3 rounded-xl border border-hairline px-3.5 py-2.5">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-ink">
                      {p.id === "razorpay" ? "Razorpay" : "Stripe"} <span className="text-ink-3">· {p.region}</span>
                    </div>
                    <div className="text-[12px] text-ink-3">
                      Pro {p.plans.pro.price} · Pro Max {p.plans.pro_max.price}
                    </div>
                  </div>
                  {p.available ? (
                    <Button asChild variant="primary" size="sm">
                      <Link href="/billing" onClick={() => change("minimized")}>Upgrade</Link>
                    </Button>
                  ) : (
                    <Badge tone="neutral">Coming soon</Badge>
                  )}
                </div>
              ))}
            </div>

            <div className="flex items-center justify-between px-5 pt-3 pb-4">
              <Link href="/billing" onClick={() => change("minimized")} className="text-[12.5px] text-indigo-lift hover:underline">
                Compare plans
              </Link>
              <Button variant="ghost" size="sm" onClick={() => change("closed")}>
                Maybe later
              </Button>
            </div>
          </motion.section>
        )}
      </AnimatePresence>
    </div>
  );
}
