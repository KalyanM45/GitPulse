"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CreditCard, Gift, Sparkles } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { Badge, EmptyState, PageHeading, Skeleton } from "@/components/ui/primitives";
import {
  authMessage,
  billingApi,
  type Billing,
  type PaymentProvider,
  type RazorpaySuccess,
} from "@/lib/auth";
import { planFeatures } from "@/lib/plans";

const BILLING_KEY = ["billing"] as const;

export default function BillingPage() {
  // useSearchParams needs a Suspense boundary for the static build.
  return (
    <Suspense fallback={<Skeleton className="h-64 w-full" />}>
      <BillingContent />
    </Suspense>
  );
}

function BillingContent() {
  const { reloadAppUser } = useAuth();
  const qc = useQueryClient();
  const params = useSearchParams();
  const router = useRouter();
  const [notice, setNotice] = useState<{ tone: "info" | "error"; msg: string } | null>(null);

  const { data, isLoading, refetch } = useQuery({ queryKey: BILLING_KEY, queryFn: billingApi.get });

  // Back from Stripe Checkout. The webhook may land a moment after the redirect,
  // so re-read a few times until Pro shows up.
  const checkout = params.get("checkout");
  useEffect(() => {
    if (!checkout) return;
    router.replace("/billing");
    if (checkout === "canceled") {
      setNotice({ tone: "info", msg: "Checkout was cancelled. You haven't been charged." });
      return;
    }
    setNotice({ tone: "info", msg: "Payment received. Activating Pro…" });
    let tries = 0;
    const timer = setInterval(async () => {
      tries += 1;
      const { data: b } = await refetch();
      if (b?.plan === "pro" || tries >= 10) {
        clearInterval(timer);
        setNotice(
          b?.plan === "pro"
            ? { tone: "info", msg: "Welcome to GitPulse Pro!" }
            : { tone: "info", msg: "Your payment is being confirmed. Pro will switch on within a few minutes." },
        );
        void reloadAppUser();
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [checkout, refetch, reloadAppUser, router]);

  const updated = (b: Billing) => {
    qc.setQueryData(BILLING_KEY, b);
    void reloadAppUser();
  };

  if (isLoading || !data) {
    return (
      <div className="space-y-8">
        <PageHeading title="Billing" description="Your plan and payments." />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!data.enabled) {
    return (
      <EmptyState
        icon={<CreditCard className="size-6" />}
        title="Billing isn't switched on"
        description="Every account has all features."
      />
    );
  }

  return (
    <div className="space-y-8">
      <PageHeading title="Billing" description="Your plan and payments." />
      {notice && <FormAlert tone={notice.tone}>{notice.msg}</FormAlert>}
      {data.pro_on_other_github && (
        <FormAlert tone="info">
          Your Pro is tied to the GitHub account @{data.pro_github_login}. Reconnect that account to use Pro again; it
          doesn&apos;t carry over to other GitHub accounts.
        </FormAlert>
      )}
      <div className="grid gap-6 lg:grid-cols-2">
        <PlanCard billing={data} plan="free" />
        <PlanCard billing={data} plan="pro" />
      </div>
      {data.plan === "pro" && data.subscription ? (
        <Subscription billing={data} onUpdated={updated} onError={(msg) => setNotice({ tone: "error", msg })} />
      ) : data.plan === "pro" && data.granted ? (
        <Panel>
          <PanelHeader
            title="Pro, on the house"
            description={`An admin has given you GitPulse Pro. Nothing to pay.${
              data.pro_github_login ? ` It applies to @${data.pro_github_login}.` : ""
            }`}
            action={<Gift className="size-5 text-indigo-lift" />}
          />
        </Panel>
      ) : data.plan === "free" && !data.pro_on_other_github ? (
        <Upgrade billing={data} onUpdated={updated} setNotice={setNotice} />
      ) : null}
    </div>
  );
}

// ── Plans ────────────────────────────────────────────────────────────────────

function PlanCard({ billing, plan }: { billing: Billing; plan: "free" | "pro" }) {
  const current = billing.plan === plan;
  const features = planFeatures(billing)[plan];
  const prices = billing.providers.map((p) => p.price).filter(Boolean);

  return (
    <Panel>
      <PanelHeader
        title={plan === "free" ? "Free" : "Pro"}
        description={plan === "free" ? "GitHub analytics, at no cost." : prices.join(" · ")}
        action={current ? <Badge tone={plan === "pro" ? "brand" : "neutral"}>Current plan</Badge> : undefined}
      />
      <ul className="space-y-2.5 px-6 pb-6">
        {features.map((f) => (
          <li key={f} className="flex items-start gap-2.5 text-[13.5px] text-ink-2">
            <Check className="mt-0.5 size-4 shrink-0 text-indigo-lift" />
            {f}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

// ── Upgrade ──────────────────────────────────────────────────────────────────

function Upgrade({
  billing,
  onUpdated,
  setNotice,
}: {
  billing: Billing;
  onUpdated: (b: Billing) => void;
  setNotice: (n: { tone: "info" | "error"; msg: string } | null) => void;
}) {
  const [pending, setPending] = useState<PaymentProvider["id"] | null>(null);

  const start = async (provider: PaymentProvider["id"]) => {
    setNotice(null);
    setPending(provider);
    try {
      const session = await billingApi.checkout(provider);
      if (session.provider === "stripe") {
        window.location.assign(session.url);
        return; // leaving the page; keep the button busy
      }
      await openRazorpay(session, async (reply) => {
        try {
          onUpdated(await billingApi.verifyRazorpay(reply));
          setNotice({ tone: "info", msg: "Welcome to GitPulse Pro!" });
        } catch (e) {
          setNotice({ tone: "error", msg: authMessage(e) });
        }
      });
    } catch (e) {
      setNotice({ tone: "error", msg: authMessage(e) });
    }
    setPending(null);
  };

  return (
    <Panel>
      <PanelHeader
        title="Upgrade to Pro"
        description="Renews automatically. Cancel any time; Pro stays on until the end of the period you paid for."
      />
      <div className="grid gap-3 px-6 pb-6 sm:grid-cols-2">
        {billing.providers.map((p) => (
          <div key={p.id} className="flex flex-col gap-3 rounded-xl border border-hairline p-4">
            <div>
              <div className="text-[13.5px] font-medium text-ink">{p.label}</div>
              <div className="text-[12.5px] text-ink-3">
                {p.region}
                {p.price ? ` · ${p.price}` : ""}
              </div>
            </div>
            {p.available ? (
              <Button
                onClick={() => start(p.id)}
                loading={pending === p.id}
                disabled={pending !== null && pending !== p.id}
                className="gap-2"
              >
                {pending !== p.id && <Sparkles className="size-3.5" />}
                {p.id === "razorpay" ? "Pay with Razorpay" : "Pay with card"}
              </Button>
            ) : (
              <Button disabled>{p.id === "razorpay" ? "Razorpay" : "Stripe"}: coming soon</Button>
            )}
          </div>
        ))}
      </div>
    </Panel>
  );
}

// Razorpay Checkout is a script that opens its own payment window.
declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void; on: (e: string, fn: () => void) => void };
  }
}

function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "https://checkout.razorpay.com/v1/checkout.js";
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("Couldn't load Razorpay. Check your connection and try again."));
    document.body.appendChild(s);
  });
}

async function openRazorpay(
  session: { key_id: string; subscription_id: string; email: string; name: string },
  onPaid: (reply: RazorpaySuccess) => Promise<void>,
): Promise<void> {
  await loadRazorpay();
  // Resolves when the window closes, paid or not.
  await new Promise<void>((resolve) => {
    const rzp = new window.Razorpay!({
      key: session.key_id,
      subscription_id: session.subscription_id,
      name: "GitPulse",
      description: "GitPulse Pro",
      prefill: { email: session.email, name: session.name },
      theme: { color: "#6366f1" },
      handler: (reply: RazorpaySuccess) => {
        void onPaid(reply).finally(resolve);
      },
      modal: { ondismiss: () => resolve() },
    });
    rzp.open();
  });
}

// ── Current subscription ─────────────────────────────────────────────────────

function Subscription({
  billing,
  onUpdated,
  onError,
}: {
  billing: Billing;
  onUpdated: (b: Billing) => void;
  onError: (msg: string) => void;
}) {
  const sub = billing.subscription!;
  const end = sub.current_period_end ? new Date(sub.current_period_end).toLocaleDateString() : null;
  const [confirming, setConfirming] = useState(false);

  const cancel = useMutation({
    mutationFn: billingApi.cancel,
    onSuccess: (b) => {
      setConfirming(false);
      onUpdated(b);
    },
    onError: (e) => onError(authMessage(e)),
  });
  const portal = useMutation({
    mutationFn: billingApi.portal,
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (e) => onError(authMessage(e)),
  });

  const status =
    sub.status === "past_due"
      ? "Your last payment failed; the gateway is retrying it. Update your payment method to keep Pro."
      : sub.cancel_at_period_end || sub.status === "canceled"
        ? `Cancelled. Pro stays on until ${end ?? "the end of this billing period"}.`
        : end
          ? `Renews on ${end}.`
          : "Active.";

  return (
    <Panel>
      <PanelHeader
        title="Your subscription"
        description={`Paid through ${sub.provider === "stripe" ? "Stripe" : "Razorpay"}. ${status}${
          billing.pro_github_login ? ` Pro applies to @${billing.pro_github_login}.` : ""
        }`}
        action={sub.status === "past_due" ? <Badge tone="warning">Payment due</Badge> : undefined}
      />
      <div className="flex flex-wrap gap-3 px-6 pb-6">
        {sub.can_manage_payment && (
          <Button variant="secondary" onClick={() => portal.mutate()} loading={portal.isPending}>
            Manage payment & invoices
          </Button>
        )}
        {sub.status !== "canceled" && !sub.cancel_at_period_end && (
          confirming ? (
            <>
              <Button variant="danger" onClick={() => cancel.mutate()} loading={cancel.isPending}>
                Yes, cancel at period end
              </Button>
              <Button variant="ghost" onClick={() => setConfirming(false)}>
                Keep Pro
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setConfirming(true)}>
              Cancel subscription
            </Button>
          )
        )}
      </div>
    </Panel>
  );
}
