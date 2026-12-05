import type { Billing, Plan } from "@/lib/auth";

/** sessionStorage key prefix for the upgrade prompt's state; cleared on sign-out
 *  so the prompt shows again at the next sign-in. */
export const UPGRADE_PROMPT_KEY = "gitpulse:upgrade-prompt:";

export const PLAN_NAMES: Record<Plan, string> = { free: "Free", pro: "Pro", pro_max: "Pro Max" };

export const PLAN_TAGLINES: Record<Plan, string> = {
  free: "Your GitHub analytics, refreshed every other day.",
  pro: "Fresher data, on-demand syncs and, soon, AI reports for your key repositories.",
  pro_max: "Near-live data, unlimited syncs and, soon, AI reports for every repository.",
};

/** What each plan includes, for the Billing page and the upgrade prompt. */
export function planFeatures(billing: Billing): Record<Plan, string[]> {
  const pro = billing.plans.pro;
  return {
    free: [
      "Followers, repositories, traffic and contributions",
      "Automatic sync every 48 hours (00:00 UTC, even dates)",
      "No on-demand syncs",
      "No AI analysis reports",
    ],
    pro: [
      "Automatic sync twice a day (00:00 and 12:00 UTC)",
      `"Sync now" up to ${pro.manual_syncs_per_day} times a day`,
      `AI analysis reports for up to ${pro.analysis_repos} repositories (coming soon)`,
      "Follower changes checked every hour",
      "Everything in Free",
    ],
    pro_max: [
      "Automatic sync every 2 hours",
      `Unlimited "Sync now"`,
      "AI analysis reports for every repository you own (coming soon)",
      "Follower changes checked every hour",
      "Everything in Pro",
    ],
  };
}

/** "Dec 6, 05:30" in the viewer's time zone, for a UTC instant from the API. */
export function localTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    month: "short", day: "numeric", hour: "2-digit", minute: "2-digit",
  });
}
