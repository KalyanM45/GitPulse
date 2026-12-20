/**
 * The productions: each is a whole Year in Pulse film with its own scenes,
 * look and soundtrack, drawn over the same plan (timeline.ts), so picture and
 * sound stay on the same beats whichever one plays.
 */

import type { FrameFn } from "../kit/canvas";
import type { Plan } from "../timeline";
import { drawFrame as afterglowDraw } from "./afterglow/draw";
import { renderScore as afterglowScore } from "./afterglow/score";

export interface Production {
  key: string;
  name: string;
  draw: FrameFn;
  score: (plan: Plan) => Promise<AudioBuffer>;
}

export const PRODUCTIONS: Record<string, Production> = {
  afterglow: { key: "afterglow", name: "Afterglow", draw: afterglowDraw, score: afterglowScore },
};

/** The production a year is cut in. */
export function productionFor(_year: number): Production {
  return PRODUCTIONS.afterglow;
}
