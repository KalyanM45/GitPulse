/**
 * The Year in Pulse video as a story, laid out on musical bars. A small orange
 * spark, the pulse, travels through the year: it prints the contribution
 * calendar, pulls the streak like a train, sets the weekdays bouncing, calls in
 * visitors, followers and stars, and finally becomes the personality badge.
 *
 * Every visible event (a square landing, a star dropping in) is listed here
 * with its time, so the pictures (draw.ts) and the music (score.ts) hit together:
 * each landing plays a note, which is how the data becomes the melody.
 */

import type { PulseRecap } from "@/lib/types";

export const W = 1080;
export const H = 1920;
export const FPS = 30;

export type SceneKey =
  | "open" | "beginning" | "contributions" | "streak" | "rhythm" | "hours" | "reach"
  | "audience" | "rank" | "stars" | "facts" | "languages" | "archetype" | "outro";

/** How the music behaves under a scene. */
export type Section = "intro" | "rise" | "grooveA" | "grooveB" | "breakdown" | "drop" | "outro";

export interface Scene {
  key: SceneKey;
  start: number;
  dur: number;
  bars: number;
  section: Section;
  index: number;
}

/** A moment the music answers: `note` is a scale step (0 = the root), `kind` picks the sound. */
export interface Hit {
  t: number;
  kind: "mallet" | "glock" | "pop" | "drop" | "thump" | "block";
  note: number;
  gain: number;
}

export interface Day {
  i: number; // day of year
  level: number;
  col: number; // week column, 0–53
  row: number; // weekday, 0 = Sunday
  month: number;
  land: number; // scene-local seconds
}

export interface Plan {
  recap: PulseRecap;
  bpm: number;
  beat: number;
  bar: number;
  /** Semitones from C: the key of the music. */
  key: number;
  scenes: Scene[];
  count: number;
  duration: number;
  /** Transition length: the camera pans from one scene to the next. */
  pan: number;
  hits: Hit[];
  /** Day squares of the calendar that land, in order. */
  days: Day[];
  /** Follower dots and stars: scene-local times each one sets off. */
  arrivals: { followers: number[]; leavers: number[]; stars: number[] };
}

/** Seconds a falling thing takes to arrive. */
export const FALL = 0.5;

const KEYS: Record<string, number> = {
  star_magnet: 0, crowd_puller: 2, collaborator: -3, metronome: 5,
  marathoner: -5, builder: -2, connector: 3, weekend_builder: 1, spark: 0,
};

/** The repository to feature: the one that gained the most stars, else the most visited. */
/** Follower ranks, widest first: the world, then the country, then the region. */
export function rankSteps(r: PulseRecap) {
  const f = r.ranks?.followers;
  // Only worth a scene when it is a place to be proud of: the top tenth of GitHub.
  if (!f || f.world < 1 || !f.users || f.world / f.users > 0.1) return null;
  const steps = [{ rank: f.world, label: "worldwide, by followers", ring: "WORLD" }];
  if (f.country) steps.push({ rank: f.country.rank, label: `in ${f.country.name}`, ring: f.country.name.toUpperCase() });
  if (f.region && f.region.name !== f.country?.name && (!f.country || f.region.rank <= f.country.rank)) steps.push({ rank: f.region.rank, label: `in ${f.region.name}`, ring: f.region.name.toUpperCase() });
  return steps;
}
/** When each rank step lands (scene-local). */
export const rankTime = (i: number, n: number, beat: number) => beat * 0.25 + i * (n > 2 ? beat * 2.25 : beat * 3);

const SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDate = (d: string) => `${SHORT[+d.slice(5, 7) - 1]} ${+d.slice(8, 10)}`;

/** Quick facts: at most four tiles, collaboration first when there is any. */
export function factList(r: PulseRecap) {
  const c = r.contributions;
  const h = r.habits;
  const out: { value: string; lines: [string, string] }[] = [];
  const num = (n: number) => n.toLocaleString("en-US");
  if (c?.prs) out.push({ value: num(c.prs), lines: ["pull requests", "opened"] });
  if (c?.reviews) out.push({ value: num(c.reviews), lines: ["code reviews", "given"] });
  if (h) {
    const wk = h.weekend_share >= 35;
    out.push({ value: `${wk ? h.weekend_share : 100 - h.weekend_share}%`, lines: ["of contributions", wk ? "on weekends" : "on weekdays"] });
    if (h.longest_break && h.longest_break.days >= 7 && h.longest_break.days < 300)
      out.push({ value: `${h.longest_break.days} days`, lines: ["longest break", `${shortDate(h.longest_break.from)} – ${shortDate(h.longest_break.to)}`] });
  }
  if (r.repositories.created) out.push({ value: num(r.repositories.created), lines: ["new", r.repositories.created === 1 ? "repository" : "repositories"] });
  if (h?.busiest_repo) out.push({ value: num(h.busiest_repo.commits), lines: ["commits to", h.busiest_repo.name] });
  return out.length >= 3 ? out.slice(0, 4) : null;
}
export const factTime = (i: number, beat: number) => beat * (0.75 + i * 1.25);

export function topRepo(r: PulseRecap) {
  const s = r.stars?.top_repos[0];
  const v = r.reach?.top_repos[0];
  if (s && s.gained > 0) {
    const vv = r.reach?.top_repos.find((x) => x.name === s.name);
    return { name: s.name, gained: s.gained, stars: s.stars, views: vv?.views ?? null };
  }
  if (v) return { name: v.name, gained: 0, stars: null as number | null, views: v.views as number | null };
  return null;
}

/** Where the account stands in line: its percentile among all GitHub accounts, and its dot of 100. */
export function placeInLine(r: PulseRecap) {
  const a = r.account;
  if (!a || !a.newest_id || a.id >= a.newest_id) return null;
  const frac = a.id / a.newest_id;
  const days = Math.max(0, Math.round((Date.parse(`${r.through}T12:00:00Z`) - Date.parse(a.created_at)) / 86400000));
  return { id: a.id, created: a.created_at.slice(0, 10), days, before: Math.min(99, Math.floor((1 - frac) * 100)), dot: Math.min(99, Math.floor(frac * 100)) };
}

/** The busiest hour of the day, and the part of the day it belongs to. */
export function peakHour(r: PulseRecap) {
  const h = r.contributions?.hours;
  const total = h ? h.reduce((x, y) => x + y, 0) : 0;
  if (!h || total < 20) return null;
  const hour = h.indexOf(Math.max(...h));
  const parts = [
    { name: "Night owl", from: 21, to: 5, label: "after 9 PM" },
    { name: "Early bird", from: 5, to: 12, label: "before noon" },
    { name: "Afternoon builder", from: 12, to: 17, label: "between noon and 5 PM" },
    { name: "Evening coder", from: 17, to: 21, label: "between 5 and 9 PM" },
  ];
  const inPart = (x: number, p: (typeof parts)[number]) => (p.from < p.to ? x >= p.from && x < p.to : x >= p.from || x < p.to);
  const part = parts.find((p) => inPart(hour, p))!;
  const share = Math.round((h.reduce((x, v, i) => x + (inPart(i, part) ? v : 0), 0) / total) * 100);
  return { hours: h, total, hour, part: part.name, when: part.label, share };
}

export const hourLabel = (h: number) => `${h % 12 || 12} ${h < 12 ? "AM" : "PM"}`;

/** A deterministic random number in [0, 1) for a seed, so every render is identical. */
export function rnd(seed: number) {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

const WEEKDAY3 = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

/**
 * The cars of the streak train. A streak of up to four weeks shows its days;
 * longer ones are grouped into weeks (up to 28 of them), and the longest into
 * months, each showing how many of its days were in the streak.
 */
export function streakBlocks(len: number, startIso: string | null | undefined) {
  const start = startIso ? Date.parse(`${startIso}T00:00:00Z`) : NaN;
  const ok = !Number.isNaN(start);
  const day = (i: number) => new Date(start + i * 86400000);
  if (len <= 28) {
    return {
      unit: "day" as const,
      blocks: Array.from({ length: len }, (_, i) => (ok ? { top: WEEKDAY3[day(i).getUTCDay()], big: String(day(i).getUTCDate()) } : { top: "DAY", big: String(i + 1) })),
    };
  }
  if (len <= 196) {
    return { unit: "week" as const, blocks: Array.from({ length: Math.ceil(len / 7) }, (_, i) => ({ top: "WEEK", big: String(i + 1) })) };
  }
  if (!ok) return { unit: "month" as const, blocks: Array.from({ length: Math.ceil(len / 30.5) }, (_, i) => ({ top: "MONTH", big: String(i + 1) })) };
  const months: { top: string; big: string }[] = [];
  let key = -1;
  let count = 0;
  for (let i = 0; i < len; i++) {
    const d = day(i);
    const k = d.getUTCFullYear() * 12 + d.getUTCMonth();
    if (k !== key) {
      if (key >= 0) months.push({ top: SHORT[key % 12].toUpperCase(), big: String(count) });
      key = k;
      count = 0;
    }
    count++;
  }
  months.push({ top: SHORT[key % 12].toUpperCase(), big: String(count) });
  return { unit: "month" as const, blocks: months };
}

/** When each block of the streak train couples on (scene-local); `k` is the number of blocks. */
export function streakTimes(k: number, beat: number) {
  const step = k <= 7 ? beat / 2 : beat / 4;
  return Array.from({ length: k }, (_, i) => beat + i * step);
}

export function buildPlan(r: PulseRecap): Plan {
  const c = r.contributions;
  const share = c && c.days ? c.active_days / c.days : 0;
  const bpm = 116 + Math.round(Math.min(1, share * 2) * 8);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const q = (x: number, step = beat / 4) => Math.round(x / step) * step;

  const list: [SceneKey, number, Section][] = [["open", 3, "intro"]];
  const place = placeInLine(r);
  if (place) list.push(["beginning", 4, "rise"]);
  if (c && c.total > 0) list.push(["contributions", 4, "grooveA"]);
  if (c && c.longest_streak > 1) list.push(["streak", 2, "grooveA"]);
  if (c && c.busiest_weekday !== null && c.active_days > 6) list.push(["rhythm", 3, "grooveA"]);
  const peak = peakHour(r);
  if (peak) list.push(["hours", 3, "grooveA"]);
  if (r.reach && r.reach.views > 0) list.push(["reach", 3, "grooveB"]);
  // Followers only when the year ended up: a net loss is not worth a scene of its own.
  if (r.audience && r.audience.gained > 0 && r.audience.gained > r.audience.lost) list.push(["audience", 3, "grooveB"]);
  const ranks = rankSteps(r);
  if (ranks) list.push(["rank", 2, "grooveB"]);
  if (r.stars && r.stars.gained > 0) list.push(["stars", 3, "grooveB"]);
  const facts = factList(r);
  if (facts) list.push(["facts", 2, "grooveB"]);
  if (r.repositories.languages.length > 1) list.push(["languages", 2, "breakdown"]);
  list.push(["archetype", 3, "drop"]);
  list.push(["outro", 5, "outro"]);

  let t = 0;
  let n = 0;
  const scenes: Scene[] = list.map(([key, bars, section]) => {
    const numbered = key !== "open" && key !== "outro";
    if (numbered) n++;
    const s: Scene = { key, start: t, dur: bars * bar, bars, section, index: numbered ? n : 0 };
    t += s.dur;
    return s;
  });
  const at = (k: SceneKey) => scenes.find((s) => s.key === k);

  const hits: Hit[] = [];
  const hit = (t: number, kind: Hit["kind"], note: number, gain = 1) => hits.push({ t, kind, note, gain });

  // Opening: the four digits of the year drop in on the beats of the third bar.
  const open = scenes[0];
  for (let i = 0; i < 4; i++) hit(open.start + bar * 2 + beat * i, "thump", [0, 2, 4, 7][i], 1);

  // The beginning: the dots of everyone who joined before you light up in a run
  // of sixteenths, and yours lands on a downbeat.
  const bg = at("beginning");
  if (place && bg) {
    // A rising run of sixteenths while the dots fill, then yours on the downbeat.
    const steps = Math.min(16, Math.max(4, place.dot));
    for (let j = 0; j < steps; j++) hit(bg.start + bar + j * (beat / 4) * Math.floor(16 / steps), "mallet", Math.floor((j / steps) * 10), 0.45 + 0.4 * (j / steps));
    hit(bg.start + bar * 2, "thump", 7, 0.9);
  }

  // Contributions: the spark crosses the first half of the year, then the second;
  // each active day drops from it and lands on the nearest sixteenth note.
  const days: Day[] = [];
  const cs = at("contributions");
  if (c && cs) {
    const sweep = bar;
    const t0 = beat;
    c.calendar.levels.forEach((level, i) => {
      if (!level) return;
      const col = Math.floor((c.calendar.offset + i) / 7);
      const row = (c.calendar.offset + i) % 7;
      const half = col < 27 ? 0 : 1;
      const x = half ? (col - 27) / 27 : col / 27;
      const land = q(t0 + half * sweep + x * sweep + FALL * 0.6);
      const month = new Date(Date.UTC(r.year, 0, 1 + i)).getUTCMonth();
      days.push({ i, level, col, row, month, land });
    });
    // A mallet note per landing, pitched by how busy the day was; days landing
    // together make a chord rather than a louder note.
    const seen = new Map<number, number>();
    for (const d of days) {
      const k = Math.round(d.land * 1000);
      const m = seen.get(k) ?? 0;
      seen.set(k, m + 1);
      if (m < 2) hit(cs.start + d.land, "mallet", [0, 1, 2, 4, 5][d.level] + m * 2 + (d.row > 3 ? 3 : 0), m ? 0.55 : 1);
    }
    // Then the squares stack into months, one block note each.
    for (let m = 0; m < 12; m++) if (c.monthly[m]) hit(cs.start + bar * 2.5 + m * (beat / 4), "block", m % 6, 0.5);
  }

  const ss = at("streak");
  if (c && ss) streakTimes(streakBlocks(c.longest_streak, c.longest_start).blocks.length, beat).forEach((x, i, all) => {
    if (all.length > 14 && i % 2) return;
    hit(ss.start + x, "block", i % 8, 0.8);
  });

  // Rhythm: a note as each weekday's row fills, pitched by how busy that day is,
  // and a bell when the busiest one lights up (timings match the scene's draw).
  const rs = at("rhythm");
  if (c && rs) {
    const max = Math.max(...c.weekday_avg, 0.01);
    [1, 2, 3, 4, 5, 6, 0].forEach((d, k) => {
      const v = c.weekday_avg[d];
      if (v > 0) hit(rs.start + beat * 0.5 + k * beat * 0.5, "mallet", Math.round((v / max) * 7), 0.45 + 0.4 * (v / max));
    });
    hit(rs.start + beat * 4.5, "glock", 9, 1);
  }

  // Your hour: the clock hand sweeps midnight to midnight, a note for every hour
  // you pushed, pitched by how busy it was.
  const hs = at("hours");
  if (peak && hs) {
    const max = Math.max(...peak.hours);
    peak.hours.forEach((v, h) => {
      if (!v) return;
      hit(hs.start + hourTime(h, beat), h === peak.hour ? "glock" : "mallet", Math.round((v / max) * 7), h === peak.hour ? 1 : 0.35 + 0.5 * (v / max));
    });
  }

  // Followers drift in and a few unfollowers drift away; stars fall into the repository.
  const followers: number[] = [];
  const leavers: number[] = [];
  const au = at("audience");
  if (r.audience && au) {
    const kIn = Math.min(120, r.audience.gained, Math.max(8, Math.round(Math.sqrt(r.audience.gained) * 5)));
    for (let i = 0; i < kIn; i++) followers.push(beat + (i / kIn) ** 0.85 * bar * 1.5 + rnd(i) * 0.08);
    const kOut = r.audience.lost ? Math.max(1, Math.round((kIn * r.audience.lost) / r.audience.gained)) : 0;
    // However many leave, they are all gone a beat before the scene ends.
    const step = Math.min(beat / 4, (beat * 2) / kOut);
    for (let i = 0; i < kOut; i++) leavers.push(bar * 2 + beat * 0.5 + i * step);
    followers.forEach((x, i) => i % 4 === 0 && hit(au.start + q(x + FALL), "pop", [0, 2, 4, 7, 9, 7][(i / 4) % 6], 0.6));
    leavers.forEach((x, i) => i < 4 && hit(au.start + x, "drop", -i, 0.5));
  }
  const stars: number[] = [];
  const st = at("stars");
  if (r.stars && st) {
    const k = Math.min(40, r.stars.gained, Math.max(6, Math.round(Math.sqrt(r.stars.gained) * 0.9)));
    for (let i = 0; i < k; i++) stars.push(q(beat * 1.5 + (i / k) * bar * 1.25, beat / 4));
    const seen = new Set<number>();
    stars.forEach((x, i) => {
      const land = x + FALL;
      if (seen.has(land)) return;
      seen.add(land);
      hit(st.start + land, "glock", [0, 2, 4, 7, 9, 7, 4, 2][i % 8] + (i >= 8 ? 5 : 0), 0.8);
    });
  }

  // Rank: each zoom in lands hard; the last one rings.
  const rk = at("rank");
  if (rk && ranks) ranks.forEach((_, i) => {
    const t0 = rk.start + rankTime(i, ranks.length, beat);
    hit(t0, "thump", [0, 4, 7][i], 0.9);
    if (i === ranks.length - 1) hit(t0, "glock", 14, 1);
  });
  const fs = at("facts");
  if (fs && facts) facts.forEach((_, i) => hit(fs.start + factTime(i, beat), "block", [0, 4, 7, 9][i], 0.8));

  const ls = at("languages");
  if (ls) r.repositories.languages.slice(0, 5).forEach((_, i) => hit(ls.start + beat * (1 + i), "block", [0, 2, 4, 5, 7][i], 0.7));

  const out = at("outro");
  if (out) for (let i = 0; i < 6; i++) hit(out.start + beat * (2 + i), "pop", [0, 2, 4, 7, 6, 4][i], 0.6);

  return {
    recap: r, bpm, beat, bar, key: KEYS[r.archetype.key] ?? 0, scenes, count: n, duration: t,
    pan: beat * 1.5, hits, days, arrivals: { followers, leavers, stars },
  };
}

/** When the k-th dot of the beginning lights up (scene-local): the last one, yours, on the downbeat of bar 2. */
export function beginLit(k: number, n: number, beat: number, bar: number) {
  return k >= n ? bar * 2 : bar + (k / Math.max(1, n)) * (bar - beat / 4);
}

/** When the clock hand passes hour h (scene-local): one sixteenth an hour, from beat 2. */
export const hourTime = (h: number, beat: number) => beat * 2 + h * (beat / 4);

export function sceneAt(plan: Plan, time: number): Scene {
  for (let i = plan.scenes.length - 1; i >= 0; i--) if (time >= plan.scenes[i].start) return plan.scenes[i];
  return plan.scenes[0];
}
