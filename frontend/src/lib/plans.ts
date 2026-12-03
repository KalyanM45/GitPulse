import type { Billing } from "@/lib/auth";

/** sessionStorage key prefix for the upgrade prompt's state; cleared on sign-out
 *  so the prompt shows again at the next sign-in. */
export const UPGRADE_PROMPT_KEY = "gitpulse:upgrade-prompt:";

/** What each plan includes, for the Billing page and the upgrade prompt. */
export function planFeatures(billing: Billing) {
  const { free_sync_hours: free, pro_sync_hours: pro } = billing.limits;
  return {
    free: [
      "GitHub analytics: followers, repositories, traffic and contributions",
      `Automatic sync every ${free} hours`,
      `"Sync now" once every ${free} hours`,
      "No AI analysis reports",
    ],
    pro: [
      "AI analysis report for each repository (coming soon)",
      `Automatic sync every ${pro} hours`,
      "Follower changes checked every hour",
      `"Sync now" any time`,
      "Everything in Free",
    ],
  };
}
