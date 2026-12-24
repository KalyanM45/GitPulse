"use client";

import { Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { API_BASE } from "@/lib/base-path";
import type { ColorName, Style } from "@/lib/rank-art/draw";
import type { RankCard } from "@/lib/rank-card";
import { Card } from "./card";
import { RankForm, TYPED } from "./rank-form";

type State =
  | { kind: "loading" }
  | { kind: "waiting" }
  | { kind: "card"; card: RankCard }
  | { kind: "missing" }
  | { kind: "stopped"; message: string };

const TRIES = 12;

export function RankResult({ login, first }: { login: string; first: { style: Style; color: ColorName } }) {
  const [state, setState] = useState<State>({ kind: "loading" });
  const [round, setRound] = useState(0);
  const [mine, setMine] = useState(false);

  useEffect(() => {
    try {
      setMine(sessionStorage.getItem(TYPED) === login.toLowerCase());
    } catch {
      /* private mode */
    }
    const stop = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load(tries: number) {
      let wait = 5;
      try {
        const res = await fetch(`${API_BASE}/api/rank-card/${login}`, { signal: stop.signal });
        if (res.ok) return setState({ kind: "card", card: (await res.json()) as RankCard });
        if (res.status === 404) return setState({ kind: "missing" });
        const detail = (await res.json().catch(() => null))?.detail;
        if (detail?.code === "too_many") return setState({ kind: "stopped", message: detail.message });
        wait = Number(detail?.wait) || wait;
      } catch {
        if (stop.signal.aborted) return;
      }
      if (tries >= TRIES || wait > 300)
        return setState({ kind: "stopped", message: "GitHub is taking longer than usual. Try again in a few minutes." });
      setState({ kind: "waiting" });
      // Spread out, so everyone in line doesn't come back in the same second.
      timer = setTimeout(() => load(tries + 1), (Math.min(wait, 20) + Math.random() * 5) * 1000);
    }
    setState({ kind: "loading" });
    void load(1);
    return () => {
      stop.abort();
      clearTimeout(timer);
    };
  }, [login, round]);

  if (state.kind === "loading" || state.kind === "waiting")
    return (
      <div role="status" className="flex min-h-80 flex-col items-center justify-center gap-4 text-center">
        <Loader2 className="size-6 animate-spin text-indigo-lift" aria-hidden />
        <p className="text-[17px] font-medium text-ink">
          {state.kind === "loading" ? `Looking up @${login}` : "You're in line"}
        </p>
        {state.kind === "waiting" && (
          <p className="max-w-sm text-[14px] text-ink-3">Many people are checking their rank. Keep this page open, yours comes next.</p>
        )}
      </div>
    );

  if (state.kind === "missing" || state.kind === "stopped")
    return (
      <div className="flex min-h-80 flex-col items-center justify-center gap-6 text-center">
        <div role="alert">
          <h1 className="text-[26px] font-semibold tracking-[-0.02em] text-ink">
            {state.kind === "missing" ? `Nobody is called @${login}` : "Not just yet"}
          </h1>
          <p className="mt-2 text-[15px] text-ink-3">
            {state.kind === "missing" ? "Check the spelling. Organizations don't have a rank." : state.message}
          </p>
        </div>
        {state.kind === "missing" ? <RankForm /> : <Button onClick={() => setRound((n) => n + 1)}>Try again</Button>}
      </div>
    );

  return <Card card={state.card} mine={mine} first={first} />;
}
