"use client";

import { motion } from "framer-motion";
import { Eye, Github, LineChart, Lock, Sparkles, Users } from "lucide-react";
import Link from "next/link";
import { GetStartedButton } from "@/components/access/get-started";
import { Button } from "@/components/ui/button";
import { DashboardMockup } from "./mockup";

const ease = [0.16, 1, 0.3, 1] as const;

function rise(delay: number) {
  return {
    initial: { opacity: 0, y: 12 },
    animate: { opacity: 1, y: 0 },
    transition: { duration: 0.7, delay, ease },
  };
}

/** Two short lines; the claim lands on the second, in the accent. */
function Headline() {
  const lines: { words: string[]; className: string }[] = [
    { words: ["GitHub", "forgets."], className: "text-ink" },
    { words: ["GitPulse", "doesn't."], className: "text-indigo-lift" },
  ];

  let i = 0;
  return (
    // Scales with viewport height as well as width, so a short laptop screen
    // still fits the whole hero without a scroll.
    <h1 className="text-[clamp(2.5rem,min(5.4vw,7.6vh),4.6rem)] leading-[1.0] font-semibold tracking-[-0.04em] text-balance">
      {lines.map((line, li) => (
        <span key={li} className="block overflow-hidden pb-1.5">
          {line.words.map((word) => {
            const delay = 0.08 + i++ * 0.06;
            return (
              <motion.span
                key={word + delay}
                initial={{ y: "100%", opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                transition={{ duration: 0.9, delay, ease }}
                className={`mr-[0.22em] inline-block ${line.className}`}
              >
                {word}
              </motion.span>
            );
          })}
        </span>
      ))}
    </h1>
  );
}

/**
 * What it does, as three ruled columns. AI analysis is not shipped yet, so it
 * carries a "Soon" tag rather than being presented as something it does today.
 */
function Pillars() {
  const pillars = [
    {
      icon: Users,
      title: "Audience",
      body: "Every follower, unfollower and re-follow, and the day GitPulse noticed.",
    },
    {
      icon: LineChart,
      title: "Repository traffic",
      body: "Views and clones recorded daily, kept long after GitHub drops them.",
    },
    {
      icon: Sparkles,
      title: "AI reports",
      body: "Reads your repository and its history, and writes the report.",
      soon: true,
    },
  ];

  return (
    <motion.ul
      {...rise(0.7)}
      className="mt-9 grid border-t border-hairline sm:grid-cols-3 sm:divide-x sm:divide-hairline lg:mt-10"
    >
      {pillars.map(({ icon: Icon, title, body, soon }, idx) => (
        <li key={title} className={`pt-4 pb-1 sm:pr-5 ${idx > 0 ? "sm:pl-5" : ""}`}>
          <div className="flex items-center gap-2">
            <Icon className="size-3.5 text-indigo-lift" />
            <p className="text-[13px] font-medium text-ink">{title}</p>
            {soon && (
              <span className="rounded-[4px] border border-hairline-strong px-1.5 py-px font-mono text-[9.5px] tracking-wide text-ink-3 uppercase">
                Soon
              </span>
            )}
          </div>
          <p className="mt-1.5 text-[12.5px] leading-relaxed text-ink-3">{body}</p>
        </li>
      ))}
    </motion.ul>
  );
}

export function Hero() {
  return (
    // Single screen: the hero and the footer line (57px) fill the viewport, so the page doesn't scroll on
    // desktop. min-h-dvh (not h-dvh) so it still grows when content wraps on mobile.
    <section className="relative isolate flex min-h-dvh items-center pt-24 pb-12 sm:min-h-[calc(100dvh-57px)] lg:pt-20 lg:pb-10">
      <div className="mx-auto grid w-full max-w-7xl items-center gap-12 px-6 lg:grid-cols-[1.02fr_1fr] lg:gap-16 lg:px-8">
        {/* ── Left ── */}
        <div>
          <motion.div {...rise(0)}>
            <span className="inline-flex items-center gap-2 rounded-full border border-hairline-strong bg-surface py-1 pr-3 pl-1">
              <span className="rounded-full bg-indigo-2/15 px-2 py-0.5 font-mono text-[10.5px] font-medium text-indigo-lift">
                Free · Open source
              </span>
              <span className="text-[12.5px] text-ink-2">Sign up with GitHub in a minute</span>
            </span>
          </motion.div>

          <div className="mt-6 lg:mt-7">
            <Headline />
          </div>

          <motion.p
            {...rise(0.45)}
            className="mt-5 max-w-xl text-[clamp(14px,2vh,16px)] leading-[1.65] text-ink-3 lg:mt-6"
          >
            See <span className="text-ink">who followed you, who left, and when</span>, all on
            one dashboard. GitHub keeps only <span className="text-ink">14 days</span> of
            repository traffic; GitPulse records views and clones{" "}
            <span className="text-ink">every day</span> and builds the full history it never
            gave you.
          </motion.p>

          <motion.div {...rise(0.58)} className="mt-7 flex flex-wrap items-center gap-3 lg:mt-8">
            <GetStartedButton size="lg" label="Sign up with GitHub" />
            {/* No sign-in needed: a read-only view of the owner's real dashboard. */}
            <Button asChild variant="secondary" size="lg">
              <Link href="/demo/dashboard">
                <Eye className="size-4" />
                View live demo
              </Link>
            </Button>
          </motion.div>

          <motion.p
            {...rise(0.64)}
            className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-ink-3"
          >
            <span className="flex items-center gap-1.5">
              <Github className="size-3.5" />
              One click with your GitHub account
            </span>
            <span className="flex items-center gap-1.5">
              <Lock className="size-3.5" />
              Your token is stored encrypted
            </span>
          </motion.p>

          <Pillars />
        </div>

        {/* ── Right ── */}
        <DashboardMockup />
      </div>
    </section>
  );
}
