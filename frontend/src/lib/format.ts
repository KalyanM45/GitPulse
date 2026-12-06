/**
 * The API stores UTC (`datetime.now(timezone.utc)`) but MongoDB hands back naive
 * datetimes — pymongo drops the tzinfo — so the JSON carries no `Z` and no offset:
 *
 *     "2026-07-12T06:55:50.067000"
 *
 * `new Date()` reads a bare timestamp like that as LOCAL time, which silently
 * shifts every date by the viewer's UTC offset (5h30m in IST) — a sync from a
 * minute ago renders as "6 hours ago".
 *
 * So: if the string carries no timezone marker, it is UTC. Say so explicitly.
 */
export function parseApiDate(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const hasZone = /(?:[Zz]|[+-]\d{2}:?\d{2})$/.test(iso);
  const d = new Date(hasZone ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** 1_234 → "1.2k". Keeps KPI tiles from reflowing on large numbers. */
export function compact(n: number | null | undefined): string {
  if (n == null) return "—";
  if (Math.abs(n) < 1000) return String(n);
  if (Math.abs(n) < 1_000_000) {
    const v = n / 1000;
    return `${v % 1 === 0 ? v : v.toFixed(1)}k`;
  }
  const v = n / 1_000_000;
  return `${v % 1 === 0 ? v : v.toFixed(1)}M`;
}

export function comma(n: number | null | undefined): string {
  return n == null ? "—" : n.toLocaleString("en-US");
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 ** 2).toFixed(1)} MB`;
}

/*
 * Dates, one format everywhere:
 *   a day        "Dec 5"            (this year)   "Dec 5, 2025"           (other years)
 *   a moment     "Dec 5, 3:04 PM"                 "Dec 5, 2025, 3:04 PM"
 *   a month      "Dec 2026"
 *   recent       "2 hours ago" (relativeTime), with the exact moment on hover
 * Moments are shown in the display time zone (Settings → General, or the
 * browser's own when none is chosen); calendar days (no time, such as
 * "2026-11-27" from GitHub's contribution calendar) as the day they are.
 */

/** The zone moments are shown in. undefined = the browser's own. */
let displayZone: string | undefined;

/** Set the zone every moment is shown in. Unknown names fall back to the browser's. */
export function setDisplayTimeZone(zone: string | null | undefined) {
  displayZone = zone && isTimeZone(zone) ? zone : undefined;
}

/** The zone moments are shown in; undefined = the browser's own. */
export function displayTimeZone(): string | undefined {
  return displayZone;
}

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** The browser's own zone, e.g. "Asia/Kolkata". */
export function browserTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** "IST", "EDT" or "GMT+5:30": the short name of a zone at a moment (daylight saving included). */
export function zoneAbbr(zone: string | undefined = displayZone, at: Date = new Date()): string {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "short" })
    .formatToParts(at)
    .find((p) => p.type === "timeZoneName");
  return part?.value ?? "";
}

/** "2026-12-06": the calendar day of a moment in the display zone. */
function dayKey(d: Date): string {
  return d.toLocaleDateString("en-CA", { timeZone: displayZone });
}

function sameYear(d: Date, timeZone: string | undefined = displayZone) {
  const y = (x: Date) => x.toLocaleDateString("en-US", { year: "numeric", timeZone });
  return y(d) === y(new Date());
}

export function formatDate(iso: string | null | undefined): string {
  const d = parseApiDate(iso);
  if (!d) return "—";
  return d.toLocaleDateString("en-US", {
    timeZone: displayZone,
    day: "numeric",
    month: "short",
    ...(sameYear(d) ? {} : { year: "numeric" }),
  });
}

export function formatDateTime(iso: string | null | undefined): string {
  const d = parseApiDate(iso);
  if (!d) return "—";
  return d.toLocaleString("en-US", {
    timeZone: displayZone,
    day: "numeric",
    month: "short",
    ...(sameYear(d) ? {} : { year: "numeric" }),
    hour: "numeric",
    minute: "2-digit",
  });
}

/** "2026-03" or any date in that month as "Mar 2026". */
export function monthLabel(v: string | null | undefined): string {
  if (!v) return "—";
  const d = new Date(`${v.slice(0, 7)}-01T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

export function relativeTime(iso: string | null | undefined): string {
  const d = parseApiDate(iso);
  if (!d) return "—";
  const then = d.getTime();

  const secs = Math.round((then - Date.now()) / 1000);
  const abs = Math.abs(secs);
  const rtf = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

  if (abs < 60) return rtf.format(Math.round(secs), "second");
  if (abs < 3600) return rtf.format(Math.round(secs / 60), "minute");
  if (abs < 86400) return rtf.format(Math.round(secs / 3600), "hour");
  if (abs < 2_592_000) return rtf.format(Math.round(secs / 86400), "day");
  if (abs < 31_536_000) return rtf.format(Math.round(secs / 2_592_000), "month");
  return rtf.format(Math.round(secs / 31_536_000), "year");
}

/** GitHub's own language colours — recognisable at a glance, so don't re-theme them. */
export const LANGUAGE_COLORS: Record<string, string> = {
  TypeScript: "#3178c6",
  JavaScript: "#f1e05a",
  Python: "#3572A5",
  Java: "#b07219",
  "C++": "#f34b7d",
  C: "#555555",
  "C#": "#178600",
  Go: "#00ADD8",
  Rust: "#dea584",
  Ruby: "#701516",
  PHP: "#4F5D95",
  Swift: "#F05138",
  Kotlin: "#A97BFF",
  Dart: "#00B4AB",
  HTML: "#e34c26",
  CSS: "#563d7c",
  SCSS: "#c6538c",
  Shell: "#89e051",
  Vue: "#41b883",
  Svelte: "#ff3e00",
  "Jupyter Notebook": "#DA5B0B",
  Dockerfile: "#384d54",
  Makefile: "#427819",
  R: "#198CE7",
  Lua: "#000080",
  Perl: "#0298c3",
  Scala: "#c22d40",
  Elixir: "#6e4a7e",
  Haskell: "#5e5086",
};

const FALLBACK_HUES = ["#818cf8", "#a78bfa", "#38bdf8", "#34d399", "#fbbf24", "#fb7185"];

export function languageColor(name: string): string {
  if (LANGUAGE_COLORS[name]) return LANGUAGE_COLORS[name];
  // Stable per-name colour so a language doesn't change hue between renders.
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return FALLBACK_HUES[h % FALLBACK_HUES.length];
}

/** A calendar day ("2026-11-27", no time or zone) as "Nov 27", or "Nov 27, 2025"
 * outside this year. Read in UTC so the day never shifts with the viewer's zone. */
export function dayLabel(day: string | null | undefined): string {
  if (!day) return "—";
  const d = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    ...(sameYear(d, "UTC") ? {} : { year: "numeric" }),
  });
}

/** Minutes as "45m", "3h 20m" or "12h". */
export function minutesLabel(m: number | null | undefined): string {
  if (m == null) return "—";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return rest ? `${h}h ${rest}m` : `${h}h`;
}

/** A span in hours, in the unit a person would say: "40 min", "6 hours", "3 days". */
export function durationLabel(hours: number | null | undefined): string {
  if (hours === null || hours === undefined) return "—";
  if (hours * 60 < 1) return "< 1 min";
  if (hours < 1) return `${Math.round(hours * 60)} min`;
  if (hours < 48) {
    const h = Math.round(hours);
    return `${h} ${h === 1 ? "hour" : "hours"}`;
  }
  const d = Math.round(hours / 24);
  if (d < 60) return `${d} days`;
  const m = Math.round(d / 30);
  return `${m} months`;
}

/** Whole days since an ISO time ("today", "1 day", "12 days"). */
export function daysSince(iso: string | null | undefined): string {
  const d = parseApiDate(iso);
  if (!d) return "—";
  const days = Math.floor((Date.now() - d.getTime()) / 86_400_000);
  if (days <= 0) return "today";
  return days === 1 ? "1 day" : `${days} days`;
}

/**
 * A GitHub avatar at twice its display size (sharp on retina), resized by GitHub's
 * own CDN. Without `s`, GitHub sends the full image, up to 460 px, for a 32 px circle.
 */
export function sizedAvatar(url: string, px: number): string {
  if (!url || !url.includes("githubusercontent.com")) return url;
  const u = new URL(url);
  u.searchParams.set("s", String(px * 2));
  return u.toString();
}

function dayPart(d: Date): string {
  const now = Date.now();
  // Noon-to-noon steps keep "yesterday" right across a daylight-saving change.
  if (dayKey(d) === dayKey(new Date(now))) return "Today";
  if (dayKey(d) === dayKey(new Date(now - 86_400_000))) return "Yesterday";
  return d.toLocaleDateString("en-US", {
    timeZone: displayZone,
    day: "numeric",
    month: "short",
    ...(sameYear(d) ? {} : { year: "numeric" }),
  });
}

function clock(d: Date): string {
  return d.toLocaleTimeString("en-US", { timeZone: displayZone, hour: "numeric", minute: "2-digit" }).toLowerCase();
}

/** When "Sync now" counts reset: the next midnight in India (IST, +5:30, no daylight saving). */
export function nextSyncReset(now: number = Date.now()): string {
  const ist = 5.5 * 3_600_000;
  const day = 86_400_000;
  return new Date(Math.floor((now + ist) / day) * day + day - ist).toISOString();
}

/** A moment's time of day alone: "6:05 AM". */
export function timeOfDay(iso: string | null | undefined): string {
  const d = parseApiDate(iso);
  return d ? d.toLocaleTimeString("en-US", { timeZone: displayZone, hour: "numeric", minute: "2-digit" }) : "—";
}

/**
 * When a follow or unfollow happened, as closely as anyone can know. GitHub keeps
 * no date for it, so GitPulse only learns it between two checks: after the
 * previous one (`since`) and by the one that noticed it (`at`). Showing the time
 * of the check alone would read as the moment they followed, which it isn't.
 *
 * Without `since` (the first sync, or a change recorded before windows were kept)
 * the check time is all there is, said as "Seen …".
 */
export function changeWindow(
  at: string | null | undefined,
  since?: string | null,
): { label: string; title: string } {
  const end = parseApiDate(at);
  if (!end) return { label: "—", title: "" };
  const start = parseApiDate(since);
  if (!start || start >= end)
    return {
      label: `Seen ${relativeTime(at)}`,
      title: `Noticed by the check at ${formatDateTime(at)}. GitHub doesn't record the exact time.`,
    };
  const sameDay = dayKey(start) === dayKey(end);
  const label = sameDay
    ? `${dayPart(end)}, ${clock(start)} – ${clock(end)}`
    : `${dayPart(start)} ${clock(start)} – ${dayPart(end)} ${clock(end)}`;
  return {
    label,
    title: `Happened between GitPulse's checks at ${formatDateTime(since)} and ${formatDateTime(at)}. GitHub doesn't record the exact time.`,
  };
}
