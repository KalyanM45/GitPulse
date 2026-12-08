import type { Billing, Plan } from "@/lib/auth";
import { displayTimeZone, parseApiDate, timeOfDay } from "@/lib/format";

/** localStorage key prefix: set once the Upgrade dialog has opened by itself for
 *  a user (their first sign-in on this browser), so it doesn't open again. */
export const UPGRADE_PROMPT_KEY = "gitpulse:upgrade-shown:";

export const PLAN_NAMES: Record<Plan, string> = { free: "Free", pro: "Pro", pro_max: "Pro Max" };

/** How often followers & following are checked: the API's figure, or the plan's
 *  usual one if the API doesn't send it yet. */
export function audienceHours(billing: Billing): number {
  return billing.plans[billing.plan].audience_every_hours ?? { free: 24, pro: 12, pro_max: 3 }[billing.plan];
}

export const PLAN_TAGLINES: Record<Plan, string> = {
  free: "Your GitHub analytics, with followers checked every day and a few on-demand syncs a week.",
  pro: "Daily data, followers twice a day, on-demand syncs and, soon, AI reports for your key repositories.",
  pro_max: "Followers checked every 3 hours, unlimited syncs and, soon, AI reports for every repository.",
};

/** What each plan includes, for the Billing page and the upgrade prompt. */
export function planFeatures(billing: Billing): Record<Plan, string[]> {
  const { free, pro } = billing.plans;
  return {
    free: [
      "Followers, repositories, traffic and contributions",
      "Followers & following checked every day",
      "Repositories synced every 48 hours",
      `"Sync now" up to ${free.manual_syncs} times a week`,
      "No AI analysis reports",
    ],
    pro: [
      "Followers & following checked every 12 hours",
      "Repositories synced every day",
      `"Sync now" up to ${pro.manual_syncs} times a day`,
      `AI analysis reports for up to ${pro.analysis_repos} repositories (coming soon)`,
      "Everything in Free",
    ],
    pro_max: [
      "Followers & following checked every 3 hours",
      "Repositories synced every day",
      `Unlimited "Sync now"`,
      "AI analysis reports for every repository you own (coming soon)",
      "Everything in Pro",
    ],
  };
}



/**
 * An account's fixed sync times in the display zone: "Daily at 6:05 AM",
 * "Every other day at 6:05 AM" or "6:05 AM, 12:05 PM, 6:05 PM, 12:05 AM".
 * Worked out from the next sync, so daylight saving shifts the local time
 * the way the clock really moves.
 */
export function scheduleLabel(nextAt: string | null | undefined, everyHours: number): string {
  const first = parseApiDate(nextAt);
  if (!first) return "—";
  if (everyHours >= 48) return `Every other day at ${timeOfDay(nextAt)}`;
  if (everyHours >= 24) return `Daily at ${timeOfDay(nextAt)}`;
  const runs = Math.max(1, Math.round(24 / everyHours));
  const times = Array.from({ length: runs }, (_, i) =>
    new Date(first.getTime() + i * everyHours * 3_600_000),
  ).sort((a, b) => minutesOfDay(a) - minutesOfDay(b));
  return times.map((t) => timeOfDay(t.toISOString())).join(", ");
}

function minutesOfDay(d: Date): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: displayTimeZone(),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(d);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return n("hour") * 60 + n("minute");
}

/** What's left of the "Sync now" allowance: "Unlimited", "3 of 5 left this week". */
export function manualSyncsLabel(sync: Billing["sync"] | null | undefined): string {
  if (!sync) return "—";
  if (sync.manual_limit === null) return "Unlimited";
  if (!sync.manual_limit) return "Not included";
  return `${sync.manual_left ?? 0} of ${sync.manual_limit} left ${sync.manual_window === "week" ? "this week" : "today"}`;
}
