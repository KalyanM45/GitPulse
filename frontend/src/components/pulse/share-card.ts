/**
 * Share helpers for Year in Pulse: the headline figures, the post text and the
 * avatar as a data URL for the video canvas.
 */
import { comma } from "@/lib/format";
import type { PulseRecap } from "@/lib/types";
import { ARCHETYPES } from "./archetypes";

export interface CardStat {
  label: string;
  value: string;
}

/** The figures worth showing, strongest first; the card takes the video's summary takes the first six. */
export function cardStats(r: PulseRecap): CardStat[] {
  const out: CardStat[] = [];
  const c = r.contributions;
  if (c && c.total) out.push({ label: "Contributions", value: comma(c.total) });
  if (c && c.longest_streak) out.push({ label: "Longest streak", value: `${c.longest_streak} days` });
  if (r.reach) out.push({ label: "Repository views", value: comma(r.reach.views) });
  if (r.stars && r.stars.gained > 0) out.push({ label: "Stars gained", value: `+${comma(r.stars.gained)}` });
  if (r.audience && r.audience.gained > 0) out.push({ label: "New followers", value: `+${comma(r.audience.gained)}` });
  if (c && c.active_days) out.push({ label: "Active days", value: comma(c.active_days) });
  if (r.reach && r.reach.clones) out.push({ label: "Clones", value: comma(r.reach.clones) });
  if (c && c.prs) out.push({ label: "Pull requests", value: comma(c.prs) });
  if (r.repositories.created) out.push({ label: "New repositories", value: comma(r.repositories.created) });
  if (c && c.commits) out.push({ label: "Commits", value: comma(c.commits) });
  return out.slice(0, 6);
}

/** The avatar as a data URL, so it survives being drawn onto a canvas. GitHub's
 * avatar host allows cross-origin reads; if it doesn't answer, the video uses initials. */
export async function avatarDataUrl(url: string | undefined): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(url, { mode: "cors" });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
      reader.onerror = () => resolve(null);
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

export function shareText(r: PulseRecap): string {
  const a = ARCHETYPES[r.archetype.key];
  const bits = cardStats(r)
    .slice(0, 4)
    .map((s) => `${s.value} ${s.label.toLowerCase()}`);
  return `My ${r.year} on GitHub: ${bits.join(", ")}. I'm ${a.title}. Made with GitPulse`;
}
