/** Rank cards (/rank): a public card for any GitHub username, no sign-in. */

import { COLORS, type Art, type ColorName, type Pic, type Style } from "./rank-art/draw";

export interface RankCard {
  login: string;
  avatar_url: string;
  followers: number;
  stars: number;
  /** More stars than counted: over 100 repositories. */
  stars_more: boolean;
  contributions: number;
  since: number;
  /** By followers; null for someone who has none. */
  world: { rank: number; top: number | null } | null;
  country: { name: string; code: string; rank: number; top: number | null } | null;
}

/** GitHub's rule for usernames, near enough to catch typing mistakes. */
const LOGIN = /^[a-z0-9][a-z0-9-]{0,38}$/i;

/** The username in what someone typed: "@octocat", a profile link, or the name itself. */
export function readLogin(typed: string): string | null {
  const s = typed
    .trim()
    .replace(/^(https?:\/\/)?(www\.)?github\.com\//i, "")
    .replace(/^@/, "")
    .split(/[/?#]/)[0]
    .trim();
  return LOGIN.test(s) ? s : null;
}

export const count = (n: number) => n.toLocaleString("en-US");

/** "India", but "the United States". */
const place = (name: string) => (/^(United|Netherlands|Philippines|Bahamas|Maldives)|Republic$|Islands$/.test(name) ? `the ${name}` : name);

/** What draw.ts paints. Without followers there's no rank: how long they've been here. */
export function toArt(c: RankCard, avatar: Pic | null): Art {
  const top = c.world?.top;
  const stats: Art["stats"] = [];
  if (c.world) stats.push({ value: `#${count(c.world.rank)}`, label: "in the world", rank: true });
  if (c.country) stats.push({ value: `#${count(c.country.rank)}`, label: `in ${place(c.country.name)}`, rank: true });
  if (c.followers) stats.push({ value: count(c.followers), label: c.followers === 1 ? "follower" : "followers" });
  stats.push({ value: `${count(c.stars)}${c.stars_more ? "+" : ""}`, label: c.stars === 1 ? "star" : "stars" });
  stats.push({ value: count(c.contributions), label: c.contributions === 1 ? "contribution in a year" : "contributions in a year" });
  return {
    login: c.login,
    lead: top != null ? "Top" : "Since",
    big: top != null ? `${top}%` : String(c.since),
    over: top != null ? "By followers, in GitHub's top" : "Building on GitHub since",
    under: top != null ? "of GitHub, by followers" : "building on GitHub",
    stats,
    avatar,
  };
}

/** The picture of a number in public/rank-art: "0.01%" is n-0_01. */
export const numberFile = (big: string) => `n-${big.replace("%", "").replace(".", "_").replace("?", "q")}`;

export const STYLES: { id: Style; label: string }[] = [
  { id: "number", label: "Number" },
  { id: "coin", label: "Coin" },
];
export const COLOR_NAMES = Object.keys(COLORS) as ColorName[];

/** The look a link asks for, or the usual one. */
export function readLook(style?: string | null, color?: string | null): { style: Style; color: ColorName } {
  return {
    style: STYLES.find((s) => s.id === style)?.id ?? "number",
    color: COLOR_NAMES.find((c) => c === color) ?? "copper",
  };
}

/** What a post says. `mine`: written by the person on the card. No "@name" for
 *  others: on X that is someone else's handle, and would notify a stranger. */
export function shareText(c: RankCard, mine: boolean): string {
  const who = mine ? "I'm" : `${c.login} is`;
  if (c.world?.top != null) return `${who} in the top ${c.world.top}% of GitHub by followers.\n\nWhere do you stand?`;
  return mine
    ? `I've been on GitHub since ${c.since}, with ${count(c.contributions)} contributions in the last year.`
    : `${c.login} has been on GitHub since ${c.since}.`;
}
