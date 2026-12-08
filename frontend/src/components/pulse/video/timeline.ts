/**
 * The Year in Pulse video, laid out on musical bars. Pictures (draw.ts) and
 * sound (score.ts) both read this plan, so every cut, count-up and reveal lands
 * on the beat.
 *
 * The music follows the year: tempo from how many days were active, key from
 * the personality, groove from the busiest weekday.
 */

import type { PulseRecap } from "@/lib/types";
import { ARCHETYPES } from "../archetypes";

export const W = 1080;
export const H = 1920;
export const FPS = 30;

export type SceneKey =
  | "open" | "intro" | "contributions" | "calendar" | "rhythm" | "reach"
  | "stars" | "audience" | "languages" | "build" | "archetype" | "outro";

/** How the music behaves under a scene. */
export type Section = "open" | "groove" | "build" | "drop" | "outro";

export interface Scene {
  key: SceneKey;
  start: number; // seconds
  dur: number; // seconds
  bars: number;
  section: Section;
  /** Background colours. */
  glow: [string, string];
  /** A number counts up from `countAt` (seconds into the scene) for COUNT_LEN; the score ticks along. */
  countAt?: number;
}

export interface Plan {
  recap: PulseRecap;
  bpm: number;
  beat: number; // seconds
  bar: number; // seconds
  /** Semitones from A: the key of the music. */
  key: number;
  /** Half-time groove for weekend people, four on the floor otherwise. */
  halfTime: boolean;
  scenes: Scene[];
  duration: number;
}

export const COUNT_LEN = 1.5;

const KEYS: Record<string, number> = {
  star_magnet: 0, crowd_puller: 2, collaborator: 3, metronome: 5,
  marathoner: -5, builder: -2, connector: -4, weekend_builder: 1, spark: 0,
};

export function buildPlan(r: PulseRecap): Plan {
  const c = r.contributions;
  const share = c && c.days ? c.active_days / c.days : 0;
  const bpm = 112 + Math.round(Math.min(1, share * 1.6) * 12);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const arch = ARCHETYPES[r.archetype.key];

  const list: [SceneKey, number, Section, [string, string], number?][] = [];
  list.push(["open", 2, "open", ["#1e1b4b", "#0f172a"]]);
  list.push(["intro", 2, "groove", ["#6366f1", "#8b5cf6"]]);
  if (c && c.total > 0) list.push(["contributions", 3, "groove", ["#4f46e5", "#0891b2"], beat * 1.5]);
  if (c && c.active_days > 0) list.push(["calendar", 3, "groove", ["#4338ca", "#16a34a"], beat * 1.5]);
  if (c && c.total > 0 && c.busiest_weekday !== null) list.push(["rhythm", 2, "groove", ["#7c3aed", "#db2777"]]);
  if (r.reach) list.push(["reach", 4, "groove", ["#0284c7", "#4f46e5"], beat * 2]);
  if (r.stars && r.stars.gained > 0) list.push(["stars", 3, "groove", ["#d97706", "#9a3412"], beat * 1.5]);
  if (r.audience && (r.audience.gained > 0 || r.audience.followers > 0))
    list.push(["audience", 3, "groove", ["#db2777", "#6d28d9"], beat * 1.5]);
  if (r.repositories.languages.length) list.push(["languages", 2, "groove", ["#0d9488", "#4f46e5"]]);
  list.push(["build", 1, "build", ["#111827", "#1f2937"]]);
  list.push(["archetype", 3, "drop", [arch.from, arch.to]]);
  list.push(["outro", 3, "outro", ["#4f46e5", arch.to]]);

  let t = 0;
  const scenes: Scene[] = list.map(([key, bars, section, glow, countAt]) => {
    const s: Scene = { key, start: t, dur: bars * bar, bars, section, glow, countAt };
    t += s.dur;
    return s;
  });

  const busy = c?.busiest_weekday ?? 3;
  return {
    recap: r, bpm, beat, bar, key: KEYS[r.archetype.key] ?? 0,
    halfTime: busy === 0 || busy === 6, scenes, duration: t,
  };
}

export function sceneAt(plan: Plan, time: number): Scene {
  for (let i = plan.scenes.length - 1; i >= 0; i--) if (time >= plan.scenes[i].start) return plan.scenes[i];
  return plan.scenes[0];
}
