"use client";

import { useEffect, useState } from "react";
import type { Look } from "@/lib/rank-art/browser";
import type { Art } from "@/lib/rank-art/draw";
import { LiveCard } from "./live-card";

/** Nobody's card: question marks, so it can't be taken for a real rank. */
const SAMPLE: Art = {
  login: "you", lead: "Top", big: "?%", over: "By followers, in GitHub's top", under: "of GitHub, by followers", avatar: null,
  stats: [
    { value: "#?", label: "in the world", rank: true },
    { value: "#?", label: "in your country", rank: true },
    { value: "?", label: "followers" },
    { value: "?", label: "stars" },
    { value: "?", label: "contributions in a year" },
  ],
};
const LOOKS: Look[] = [
  { style: "number", color: "copper", size: "wide" },
  { style: "coin", color: "gold", size: "wide" },
  { style: "number", color: "blue", size: "wide" },
  { style: "coin", color: "green", size: "wide" },
];

export function RankTeaser() {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = setInterval(() => setN((x) => (x + 1) % LOOKS.length), 5200);
    return () => clearInterval(id);
  }, []);
  return <LiveCard art={SAMPLE} look={LOOKS[n]} label="An example of a rank card" />;
}
