"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CreditCard, Gift, Minus, Sparkles, Zap } from "lucide-react";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useEffect, useState } from "react";
import { useAuth } from "@/components/auth/auth-provider";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/error-state";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Badge, PageHeading, Skeleton } from "@/components/ui/primitives";
import {
  authMessage,
  billingApi,
  type Billing,
  type PaidPlan,
  type PaymentProvider,
  type Plan,
  type RazorpaySuccess,
} from "@/lib/auth";
import { PLAN_NAMES, PLAN_TAGLINES, planFeatures, scheduleLabel } from "@/lib/plans";
import { formatDate, formatDateTime } from "@/lib/format";
import { cn } from "@/lib/utils";

const BILLING_KEY = ["billing"] as const;
const PLAN_ORDER: Plan[] = ["free", "pro", "pro_max"];

type Notice = { tone: "info" | "error"; msg: string } | null;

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
  const [notice, setNotice] = useState<Notice>(null);

  const { data, isLoading, isError, error, refetch } = useQuery({ queryKey: BILLING_KEY, queryFn: billingApi.get });

  // Back from Stripe Checkout. The webhook may land a moment after the redirect,
  // so re-read a few times until the paid plan shows up.
  const checkout = params.get("checkout");
  useEffect(() => {
    if (!checkout) return;
    router.replace("/billing");
    if (checkout === "canceled") {
      setNotice({ tone: "info", msg: "Checkout was cancelled. You haven't been charged." });
      return;
    }
    setNotice({ tone: "info", msg: "Payment received. Activating your plan…" });
    let tries = 0;
    const timer = setInterval(async () => {
      tries += 1;
      const { data: b } = await refetch();
      const paid = b && b.plan !== "free";
      if (paid || tries >= 10) {
        clearInterval(timer);
        setNotice(
          paid
            ? { tone: "info", msg: `Welcome to GitPulse ${PLAN_NAMES[b.plan]}!` }
            : { tone: "info", msg: "Your payment is being confirmed. Your plan will switch on within a few minutes." },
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

  if (isError && !data) {
    return (
      <div className="space-y-8">
        <PageHeading title="Billing" description="Your plan and payments." />
        <Panel>
          <ErrorState error={error} what="your plan" onRetry={() => refetch()} />
        </Panel>
      </div>
    );
  }

  if (isLoading || !data) {
    return (
      <div className="space-y-8">
        <PageHeading title="Billing" description="Your plan and payments." />
        <Skeleton className="h-96 w-full" />
      </div>
    );
  }

  if (!data.enabled) return <PlansComingSoon plan={data.plan} contact={data.contact_email} />;

  return (
    <div className="space-y-8">
      <PageHeading title="Billing" description="Choose how fresh your data is, and how much GitPulse does for you." />
      {notice && <FormAlert tone={notice.tone}>{notice.msg}</FormAlert>}
      {data.pro_on_other_github && (
        <FormAlert tone="info">
          Your plan is tied to the GitHub account @{data.pro_github_login}. Reconnect that account to use it again; it
          doesn&apos;t carry over to other GitHub accounts.
        </FormAlert>
      )}
      <Plans billing={data} onUpdated={updated} setNotice={setNotice} />
      {data.subscription && data.plan !== "free" ? (
        <Subscription billing={data} onUpdated={updated} onError={(msg) => setNotice({ tone: "error", msg })} />
      ) : data.granted && data.plan !== "free" ? (
        <Panel>
          <PanelHeader
            title={`${PLAN_NAMES[data.plan]}, on the house`}
            description={`An admin has given you GitPulse ${PLAN_NAMES[data.plan]}. Nothing to pay.${
              data.pro_github_login ? ` It applies to @${data.pro_github_login}.` : ""
            }`}
            action={<Gift className="size-5 text-indigo-lift" />}
          />
        </Panel>
      ) : null}
      <SyncSchedule billing={data} />
    </div>
  );
}

// ── Plans ────────────────────────────────────────────────────────────────────

function Plans({
  billing,
  onUpdated,
  setNotice,
}: {
  billing: Billing;
  onUpdated: (b: Billing) => void;
  setNotice: (n: Notice) => void;
}) {
  // India pays through Razorpay (UPI, cards, netbanking), everyone else by card
  // through Stripe; the toggle picks which prices and button the cards show.
  const firstAvailable = billing.providers.find((p) => p.available)?.id ?? billing.providers[0]?.id ?? "razorpay";
  const [providerId, setProviderId] = useState<PaymentProvider["id"]>(firstAvailable);
  const provider = billing.providers.find((p) => p.id === providerId);
  const [pending, setPending] = useState<PaidPlan | null>(null);

  const sub = billing.subscription;
  const subscribed = !!sub && (sub.status === "active" || sub.status === "past_due");
  // Given by an admin and not paying: nothing to buy or switch here.
  const givenOnly = billing.granted && !subscribed && billing.plan !== "free";

  const change = useMutation({
    mutationFn: billingApi.changePlan,
    onSuccess: (b) => {
      onUpdated(b);
      setNotice({ tone: "info", msg: `You're now on ${PLAN_NAMES[b.plan]}.` });
    },
    onError: (e) => setNotice({ tone: "error", msg: authMessage(e) }),
  });

  const buy = async (plan: PaidPlan) => {
    if (!provider) return;
    setNotice(null);
    setPending(plan);
    try {
      const session = await billingApi.checkout(provider.id, plan);
      if (session.provider === "stripe") {
        window.location.assign(session.url);
        return; // leaving the page; keep the button busy
      }
      await openRazorpay(session, PLAN_NAMES[plan], async (reply) => {
        try {
          onUpdated(await billingApi.verifyRazorpay(reply));
          setNotice({ tone: "info", msg: `Welcome to GitPulse ${PLAN_NAMES[plan]}!` });
        } catch (e) {
          setNotice({ tone: "error", msg: authMessage(e) });
        }
      });
    } catch (e) {
      setNotice({ tone: "error", msg: authMessage(e) });
    }
    setPending(null);
  };

  const action = (plan: Plan) => {
    if (plan === billing.plan) return <Button disabled className="w-full">Your current plan</Button>;
    if (plan === "free") {
      return subscribed ? (
        <p className="text-center text-[12.5px] text-ink-3">Cancel your subscription below to return to Free.</p>
      ) : null;
    }
    if (givenOnly || billing.pro_on_other_github) return null;
    if (subscribed) {
      const upgrade = plan === "pro_max";
      return (
        <Button
          variant={upgrade ? "primary" : "secondary"}
          className="w-full gap-2"
          onClick={() => change.mutate(plan)}
          loading={change.isPending && change.variables === plan}
          disabled={change.isPending}
        >
          {upgrade ? <Zap className="size-3.5" /> : null}
          {upgrade ? "Upgrade to Pro Max" : "Switch to Pro"}
        </Button>
      );
    }
    const offer = provider?.plans[plan];
    if (!offer?.available) return <Button disabled className="w-full">Coming soon</Button>;
    return (
      <Button
        variant={plan === "pro" ? "primary" : "secondary"}
        className="w-full gap-2"
        onClick={() => buy(plan)}
        loading={pending === plan}
        disabled={pending !== null && pending !== plan}
      >
        {pending !== plan && <Sparkles className="size-3.5" />}
        Get {PLAN_NAMES[plan]}
      </Button>
    );
  };

  const features = planFeatures(billing);

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-ink">Plans</h2>
        {!subscribed && billing.providers.length > 1 && (
          <Tabs value={providerId} onValueChange={(v) => setProviderId(v as PaymentProvider["id"])}>
            <TabsList>
              {billing.providers.map((p) => (
                <TabsTrigger key={p.id} value={p.id}>
                  {p.region === "India" ? "India · UPI & cards" : "International · cards"}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        )}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        {PLAN_ORDER.map((plan) => {
          const current = billing.plan === plan;
          const featured = plan === "pro";
          const price =
            plan === "free"
              ? "Free"
              : (subscribed && sub?.provider
                  ? billing.providers.find((p) => p.id === sub.provider)?.plans[plan].price
                  : provider?.plans[plan].price) ?? "";
          const [amount, period] = price.split(" / ");
          return (
            <div
              key={plan}
              className={cn(
                "relative flex flex-col rounded-2xl border bg-glass p-6 backdrop-blur-xl",
                current ? "border-indigo-2/50 shadow-[0_0_0_1px_rgba(99,102,241,0.25)]" : "border-hairline",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-semibold text-ink">{PLAN_NAMES[plan]}</h3>
                {current ? (
                  <Badge tone="brand">Current</Badge>
                ) : featured && billing.plan === "free" ? (
                  <Badge tone="neutral">Most popular</Badge>
                ) : null}
              </div>
              <p className="mt-1.5 min-h-[40px] text-[13px] text-ink-3">{PLAN_TAGLINES[plan]}</p>
              <div className="mt-4 flex items-baseline gap-1.5">
                <span className="tnum text-[28px] font-semibold tracking-tight text-ink">{amount}</span>
                {period && <span className="text-[13px] text-ink-3">/ {period}</span>}
              </div>
              <ul className="mt-5 flex-1 space-y-2.5">
                {features[plan].map((f) => {
                  const missing = f.startsWith("No ");
                  return (
                    <li key={f} className={cn("flex items-start gap-2.5 text-[13px]", missing ? "text-ink-3" : "text-ink-2")}>
                      {missing ? (
                        <Minus className="mt-0.5 size-4 shrink-0 text-ink-3" />
                      ) : (
                        <Check className="mt-0.5 size-4 shrink-0 text-indigo-lift" />
                      )}
                      {f}
                    </li>
                  );
                })}
              </ul>
              <div className="mt-6">{action(plan)}</div>
            </div>
          );
        })}
      </div>
      <p className="text-[12.5px] text-ink-3">
        Plans renew automatically. Cancel any time; your plan stays on until the end of the period you paid for.
        Switching from Pro to Pro Max is prorated.
      </p>
    </section>
  );
}

// ── When the data refreshes ──────────────────────────────────────────────────

function SyncSchedule({ billing }: { billing: Billing }) {
  const s = billing.sync;
  const manual =
    s.manual_per_day === null
      ? "Unlimited"
      : s.manual_per_day === 0
        ? "Not included"
        : `${s.manual_left_today ?? 0} of ${s.manual_per_day} left today`;
  return (
    <Panel>
      <PanelHeader title="Your syncs" description="Each account syncs at its own set times. Times are shown in your time zone (Settings)." />
      <dl className="grid gap-4 px-6 pb-6 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <dt className="text-[12px] text-ink-3">Followers &amp; following</dt>
          <dd className="mt-1 text-[14px] font-medium text-ink">
            Every {billing.plans[billing.plan].audience_every_hours} hours
          </dd>
        </div>
        <div>
          <dt className="text-[12px] text-ink-3">Next full sync</dt>
          <dd className="tnum mt-1 text-[14px] font-medium text-ink">{formatDateTime(s.next_scheduled_at)}</dd>
        </div>
        <div>
          <dt className="text-[12px] text-ink-3">Full sync schedule</dt>
          <dd className="mt-1 text-[14px] font-medium text-ink">
            {scheduleLabel(s.next_scheduled_at, billing.plans[billing.plan].sync_every_hours)}
          </dd>
        </div>
        <div>
          <dt className="text-[12px] text-ink-3">&ldquo;Sync now&rdquo;</dt>
          <dd className="tnum mt-1 text-[14px] font-medium text-ink">{manual}</dd>
        </div>
      </dl>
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
  planName: string,
  onPaid: (reply: RazorpaySuccess) => Promise<void>,
): Promise<void> {
  await loadRazorpay();
  // Resolves when the window closes, paid or not.
  await new Promise<void>((resolve) => {
    const rzp = new window.Razorpay!({
      key: session.key_id,
      subscription_id: session.subscription_id,
      name: "GitPulse",
      description: `GitPulse ${planName}`,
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
  const end = sub.current_period_end ? formatDate(sub.current_period_end) : null;
  const [confirming, setConfirming] = useState(false);
  const name = PLAN_NAMES[sub.plan ?? "pro"];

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
      ? `Your last payment failed; the gateway is retrying it. Update your payment method to keep ${name}.`
      : sub.cancel_at_period_end || sub.status === "canceled"
        ? `Cancelled. ${name} stays on until ${end ?? "the end of this billing period"}.`
        : end
          ? `Renews on ${end}.`
          : "Active.";

  return (
    <Panel>
      <PanelHeader
        title={`Your ${name} subscription`}
        description={`Paid through ${sub.provider === "stripe" ? "Stripe" : "Razorpay"}. ${status}${
          billing.pro_github_login ? ` It applies to @${billing.pro_github_login}.` : ""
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
                Keep {name}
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

/** Billing switched off: the plans are announced, and everyone has everything meanwhile. */
function PlansComingSoon({ plan, contact }: { plan: Plan; contact: string | null }) {
  return (
    <div className="space-y-8">
      <PageHeading title="Plans" description="Paid plans are coming soon." />
      <FormAlert tone="info">
        You&apos;re on {PLAN_NAMES[plan]}.{" "}
        {plan === "free" ? "Your data refreshes automatically every 48 hours. " : ""}
        Pro and Pro Max are still in development
        {contact ? (
          <>
            . Need fresher data now? Request early access at{" "}
            <a href={`mailto:${contact}?subject=${encodeURIComponent("GitPulse early access request")}`} className="underline">
              {contact}
            </a>
            .
          </>
        ) : (
          "."
        )}
      </FormAlert>
      <div className="grid gap-4 md:grid-cols-3">
        {PLAN_ORDER.map((p) => (
          <Panel key={p} className="p-6">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[15px] font-semibold text-ink">{PLAN_NAMES[p]}</h2>
              <Badge>Coming soon</Badge>
            </div>
            <p className="mt-2 text-[13px] leading-relaxed text-ink-3">{PLAN_TAGLINES[p]}</p>
          </Panel>
        ))}
      </div>
    </div>
  );
}
