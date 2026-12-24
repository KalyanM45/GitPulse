"use client";

import { ArrowRight } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { readLogin } from "@/lib/rank-card";

/** Kept for this tab: the name typed here, so its card can say "I'm in the top 1%". */
export const TYPED = "gitpulse.rank.typed";

export function RankForm({ autoFocus }: { autoFocus?: boolean }) {
  const router = useRouter();
  const [value, setValue] = useState("");
  const [error, setError] = useState("");
  const [going, setGoing] = useState(false);

  function submit(e: FormEvent) {
    e.preventDefault();
    const login = readLogin(value);
    if (!login) {
      setError(value.trim() ? "That doesn't look like a GitHub username." : "Type your GitHub username first.");
      return;
    }
    try {
      sessionStorage.setItem(TYPED, login.toLowerCase());
    } catch {
      /* private mode: the card just says the name */
    }
    setGoing(true);
    router.push(`/rank/${login}`);
  }

  return (
    <form onSubmit={submit} noValidate className="w-full max-w-lg">
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <label className="flex h-12 min-w-0 shrink-0 items-center sm:flex-1 sm:shrink rounded-control border border-hairline-strong bg-surface px-4 text-[16px] focus-within:border-indigo-lift">
          <span className="sr-only">GitHub username</span>
          <span aria-hidden className="mr-0.5 text-ink-3">@</span>
          <input
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setError("");
            }}
            autoFocus={autoFocus}
            placeholder="your-github-username"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={200}
            aria-invalid={!!error}
            aria-describedby={error ? "rank-error" : undefined}
            className="h-full w-full min-w-0 bg-transparent text-ink outline-none placeholder:text-ink-3"
          />
        </label>
        <Button type="submit" variant="primary" size="lg" loading={going} className="h-12!">
          Show my rank
          {!going && <ArrowRight className="size-4" />}
        </Button>
      </div>
      <p id="rank-error" role="alert" className="mt-2 min-h-5 text-[13px] text-negative">
        {error}
      </p>
    </form>
  );
}
