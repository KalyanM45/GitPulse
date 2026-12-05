import type { Billing, Plan } from "@/lib/auth";

/** localStorage key prefix: set once the Upgrade dialog has opened by itself for
 *  a user (their first sign-in on this browser), so it doesn't open again. */
export const UPGRADE_PROMPT_KEY = "gitpulse:upgrade-shown:";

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


