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
  | "open" | "intro" | "contributions" | "calendar" | "reach"
  | "stars" | "languages" | "build" | "archetype" | "outro";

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

  // One idea per scene, two bars each: about 35 seconds in all.
  const list: [SceneKey, number, Section, [string, string], number?][] = [];
  list.push(["open", 1, "open", ["#6366f1", "#a855f7"]]);
  list.push(["intro", 2, "groove", ["#6366f1", "#a855f7"]]);
  if (c && c.total > 0) list.push(["contributions", 2, "groove", ["#34d399", "#22d3ee"], beat]);
  if (c && c.active_days > 0) list.push(["calendar", 2, "groove", ["#4ade80", "#a3e635"], beat]);
  if (r.reach && r.reach.views > 0) list.push(["reach", 2, "groove", ["#38bdf8", "#818cf8"], beat]);
  if ((r.stars && r.stars.gained > 0) || (r.audience && r.audience.gained > 0))
    list.push(["stars", 2, "groove", ["#fbbf24", "#fb923c"], beat]);
  if (r.repositories.languages.length) list.push(["languages", 2, "groove", ["#f472b6", "#a78bfa"]]);
  list.push(["build", 1, "build", ["#6366f1", "#a855f7"]]);
  list.push(["archetype", 2, "drop", [arch.from, arch.to]]);
  list.push(["outro", 2, "outro", ["#818cf8", "#c084fc"]]);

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
