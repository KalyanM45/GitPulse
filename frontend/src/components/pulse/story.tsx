"use client";

/**
 * Year in Pulse, played as a story: full-height slides that advance on their
 * own, with progress bars across the top. Tap the right of the stage (or →) to
 * skip ahead, the left (or ←) to go back; hold to pause; Space pauses too.
 *
 * Only slides with data are shown, and figures GitPulse could only track from
 * a certain day say so. Motion is transform and opacity only, so it stays
 * smooth on phones, and honours "reduce motion".
 */

import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Eye, GitPullRequest, MessageSquare, Pause, Play, Sparkles, Star, Users } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { CountUp } from "@/components/motion/primitives";
import { comma, dayLabel, languageColor, sizedAvatar } from "@/lib/format";
import type { Profile, PulseRecap } from "@/lib/types";
import { cn } from "@/lib/utils";
import { ARCHETYPES, MONTHS, MONTHS_LONG, WEEKDAYS } from "./archetypes";
import { ShareActions, ShareCardPreview } from "./share";

const EASE = [0.16, 1, 0.3, 1] as const;
const LEVELS = ["bg-white/[0.06]", "bg-indigo-900", "bg-indigo-700", "bg-indigo-500", "bg-indigo-300"];

interface Slide {
  key: string;
  /** The two colours the background drifts in. */
  glow: [string, string];
  /** ms on screen; null = stays until the viewer moves on (the last slide). */
  duration: number | null;
  body: ReactNode;
}

// ── Small building blocks ──────────────────────────────────────────────────

/** Children rise in one after another. */
function Seq({ children, i = 0, className }: { children: ReactNode; i?: number; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className={className}
      initial={reduce ? false : { opacity: 0, y: 22, filter: "blur(6px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      transition={{ duration: 0.8, delay: 0.15 + i * 0.16, ease: EASE }}
    >
      {children}
    </motion.div>
  );
}

function Kicker({ children, i = 0 }: { children: ReactNode; i?: number }) {
  return (
    <Seq i={i}>
      <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-white/60">{children}</p>
    </Seq>
  );
}

function Big({ value, prefix = "", className }: { value: number; prefix?: string; className?: string }) {
  return (
    <span className={cn("block text-[clamp(52px,17cqw,88px)] leading-[0.95] font-extrabold tracking-[-0.04em] text-white", className)}>
      {prefix}
      <CountUp value={value} duration={1.6} />
    </span>
  );
}

function Since({ day, year }: { day: string | null | undefined; year: number }) {
  if (!day || day <= `${year}-01-01`) return null;
  return <p className="text-[12px] text-white/50">Tracked since {dayLabel(day)}, when GitPulse started recording.</p>;
}

function Tile({ label, value, icon: Icon }: { label: string; value: string; icon?: typeof Star }) {
  return (
    <div className="rounded-2xl border border-white/10 bg-white/[0.05] px-3.5 py-3 backdrop-blur-sm">
      <p className="flex items-center gap-1.5 text-[11px] font-medium text-white/55">
        {Icon && <Icon className="size-3" />}
        {label}
      </p>
      <p className="tnum mt-1 text-[20px] font-bold tracking-tight text-white">{value}</p>
    </div>
  );
}

/** Bars that grow from the baseline, one after another. `hi` is highlighted. */
function Bars({ values, labels, hi, color = "#818cf8", height = 120 }: {
  values: (number | null)[];
  labels: string[];
  hi?: number | null;
  color?: string;
  height?: number;
}) {
  const reduce = useReducedMotion();
  const max = Math.max(1, ...values.map((v) => v ?? 0));
  return (
    <div className="flex items-end gap-1" style={{ height: height + 18 }} aria-hidden>
      {values.map((v, i) => (
        <div key={i} className="flex flex-1 flex-col items-center gap-1.5">
          <div className="relative flex w-full items-end" style={{ height }}>
            <motion.div
              className="w-full rounded-md"
              style={{
                height: `${Math.max(v ? 4 : 2, ((v ?? 0) / max) * 100)}%`,
                transformOrigin: "bottom",
                background: v === null ? "rgba(255,255,255,0.06)" : i === hi ? `linear-gradient(180deg,#fff,${color})` : color,
                opacity: v === null ? 1 : i === hi ? 1 : 0.55,
              }}
              initial={reduce ? false : { scaleY: 0 }}
              animate={{ scaleY: 1 }}
              transition={{ duration: 0.9, delay: 0.5 + i * 0.05, ease: EASE }}
            />
          </div>
          <span className={cn("text-[9.5px] font-medium", i === hi ? "text-white" : "text-white/40")}>{labels[i]}</span>
        </div>
      ))}
    </div>
  );
}

/** A line that draws itself left to right, with a soft fill under it. */
function GrowthLine({ values, color }: { values: (number | null)[]; color: string }) {
  const reduce = useReducedMotion();
  const pts = values.map((v, i) => [i, v] as const).filter(([, v]) => v !== null) as [number, number][];
  if (pts.length < 2) return null;
  const min = Math.min(...pts.map(([, v]) => v));
  const max = Math.max(...pts.map(([, v]) => v));
  const W = 300, H = 110;
  const xy = pts.map(([i, v]) => [(i / 11) * W, H - 8 - ((v - min) / Math.max(1, max - min)) * (H - 20)]);
  const d = xy.map(([x, y], k) => `${k ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const area = `${d} L${xy[xy.length - 1][0]} ${H} L${xy[0][0]} ${H} Z`;
  const id = `g${color.slice(1)}`;
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" aria-hidden>
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.4" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <motion.path d={area} fill={`url(#${id})`} initial={reduce ? false : { opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: 1.2, duration: 0.8 }} />
      <motion.path
        d={d}
        fill="none"
        stroke={color}
        strokeWidth={3}
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={reduce ? false : { pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 1.6, delay: 0.4, ease: EASE }}
      />
      <motion.circle
        cx={xy[xy.length - 1][0]}
        cy={xy[xy.length - 1][1]}
        r={5}
        fill="#fff"
        initial={reduce ? false : { scale: 0 }}
        animate={{ scale: [0, 1.6, 1] }}
        transition={{ delay: 1.9, duration: 0.6 }}
      />
    </svg>
  );
}

/** The heartbeat line from the GitPulse mark, drawing itself on a loop. */
function Heartbeat({ color = "#fff", className }: { color?: string; className?: string }) {
  const reduce = useReducedMotion();
  return (
    <svg viewBox="0 0 320 60" className={className} aria-hidden>
      <motion.path
        d="M0 30 H110 l12 0 10-22 16 44 16-36 12 14 H320"
        fill="none"
        stroke={color}
        strokeWidth={2.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={reduce ? false : { pathLength: 0, opacity: 0.2 }}
        animate={reduce ? undefined : { pathLength: [0, 1, 1], opacity: [0.9, 0.9, 0] }}
        transition={{ duration: 2.4, repeat: Infinity, ease: "easeInOut", times: [0, 0.7, 1] }}
      />
    </svg>
  );
}

// ── Slides ─────────────────────────────────────────────────────────────────

function Intro({ r, profile }: { r: PulseRecap; profile?: Profile }) {
  const reduce = useReducedMotion();
  return (
    <div className="flex h-full flex-col items-center justify-center text-center">
      <Kicker>Year in Pulse</Kicker>
      <Seq i={1} className="relative my-8">
        {!reduce &&
          [0, 1, 2].map((k) => (
            <motion.span
              key={k}
              className="absolute inset-0 rounded-full border border-indigo-300/50"
              initial={{ scale: 1, opacity: 0.6 }}
              animate={{ scale: 2.1, opacity: 0 }}
              transition={{ duration: 2.4, repeat: Infinity, delay: k * 0.8, ease: "easeOut" }}
            />
          ))}
        {profile?.avatar_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={sizedAvatar(profile.avatar_url, 96)} alt="" className="relative size-24 rounded-full ring-2 ring-white/80" />
        ) : (
          <div className="relative size-24 rounded-full bg-gradient-to-br from-indigo-400 to-violet-500" />
        )}
      </Seq>
      <Seq i={2}>
        <h2 className="bg-gradient-to-b from-white to-white/55 bg-clip-text text-[clamp(72px,26cqw,128px)] leading-none font-black tracking-[-0.06em] text-transparent">
          {r.year}
        </h2>
      </Seq>
      <Seq i={3}>
        <p className="mt-3 text-[17px] font-medium text-white/85">
          {profile?.name || r.login}, this was your year on GitHub.
        </p>
        <p className="mt-1 text-[13px] text-white/50">{r.complete ? "The full year." : `Up to ${dayLabel(r.through)}.`}</p>
      </Seq>
      <Heartbeat className="mt-10 w-64" />
    </div>
  );
}

function Contributions({ r }: { r: PulseRecap }) {
  const c = r.contributions!;
  return (
    <div className="flex h-full flex-col justify-center gap-6">
      <div>
        <Kicker>Contributions</Kicker>
        <Seq i={1}>
          <p className="mt-4 text-[17px] text-white/75">This year you made</p>
          <Big value={c.total} />
          <p className="text-[17px] text-white/75">contributions{c.private ? `, ${comma(c.private)} of them private` : ""}.</p>
        </Seq>
      </div>
      {/* Only what happened: a tile of zeros says nothing. */}
      <Seq i={2} className="grid grid-cols-2 gap-2">
        {c.commits > 0 && <Tile label="Commits" value={comma(c.commits)} />}
        {c.prs > 0 && <Tile label="Pull requests" value={comma(c.prs)} icon={GitPullRequest} />}
        {c.reviews > 0 && <Tile label="Reviews" value={comma(c.reviews)} icon={MessageSquare} />}
        {c.issues > 0 && <Tile label="Issues" value={comma(c.issues)} />}
        {c.active_days > 0 && <Tile label="Active days" value={comma(c.active_days)} />}
      </Seq>
      <Seq i={3}>
        <Bars values={c.monthly} labels={MONTHS.map((m) => m[0])} hi={c.best_month} />
        {c.best_month !== null && (
          <p className="mt-3 text-[14px] text-white/75">
            <span className="font-semibold text-white">{MONTHS_LONG[c.best_month]}</span> was your biggest month, with{" "}
            {comma(c.monthly[c.best_month])}.
          </p>
        )}
      </Seq>
    </div>
  );
}

function Calendar({ r }: { r: PulseRecap }) {
  const c = r.contributions!;
  const reduce = useReducedMotion();
  const cols = Math.ceil((c.calendar.offset + c.calendar.levels.length) / 7);
  const share = c.days ? Math.round((c.active_days / c.days) * 100) : 0;
  return (
    <div className="flex h-full flex-col justify-center gap-7">
      <div>
        <Kicker>Day by day</Kicker>
        <Seq i={1}>
          <p className="mt-4 text-[17px] text-white/75">Your longest streak</p>
          <Big value={c.longest_streak} className="inline" />
          <span className="ml-2 text-[22px] font-semibold text-white/80">days</span>
          {c.longest_start && c.longest_end && (
            <p className="mt-1 text-[13px] text-white/55">
              {dayLabel(c.longest_start)} to {dayLabel(c.longest_end)}
            </p>
          )}
        </Seq>
      </div>
      <Seq i={2}>
        <div
          className="grid gap-[2px]"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: "repeat(7, auto)", gridAutoFlow: "column" }}
          aria-label={`${c.active_days} active days`}
        >
          {Array.from({ length: c.calendar.offset }, (_, k) => <span key={`o${k}`} />)}
          {c.calendar.levels.map((lv, i) => {
            const col = Math.floor((i + c.calendar.offset) / 7);
            return (
              <motion.span
                key={i}
                className={cn("aspect-square rounded-[1.5px]", LEVELS[lv])}
                initial={reduce ? false : { opacity: 0, scale: 0.2 }}
                animate={{ opacity: 1, scale: 1 }}
                transition={{ duration: 0.35, delay: 0.55 + col * 0.022 + (lv ? 0.05 : 0) }}
              />
            );
          })}
        </div>
      </Seq>
      <Seq i={3} className="grid grid-cols-2 gap-2">
        <Tile label="Active days" value={`${comma(c.active_days)}`} />
        <Tile label="Of the year" value={`${share}%`} />
      </Seq>
    </div>
  );
}

function Rhythm({ r }: { r: PulseRecap }) {
  const c = r.contributions!;
  const day = c.busiest_weekday!;
  return (
    <div className="flex h-full flex-col justify-center gap-7">
      <div>
        <Kicker>Your rhythm</Kicker>
        <Seq i={1}>
          <p className="mt-4 text-[17px] text-white/75">You did your best work on</p>
          <p className="text-[clamp(44px,14cqw,72px)] leading-none font-extrabold tracking-[-0.04em] text-white">{WEEKDAYS[day]}s</p>
        </Seq>
      </div>
      <Seq i={2}>
        <Bars values={c.weekday_avg} labels={WEEKDAYS.map((d) => d.slice(0, 3))} hi={day} color="#a78bfa" height={150} />
      </Seq>
      {c.best_day && (
        <Seq i={3}>
          <p className="text-[14px] text-white/75">
            Your biggest day: <span className="font-semibold text-white">{dayLabel(c.best_day.date)}</span>, with{" "}
            {comma(c.best_day.count)} contributions.
          </p>
        </Seq>
      )}
    </div>
  );
}

function Reach({ r }: { r: PulseRecap }) {
  const x = r.reach!;
  return (
    <div className="flex h-full flex-col justify-center gap-6">
      <div>
        <Seq>
          <span className="inline-flex items-center gap-1.5 rounded-full border border-sky-300/30 bg-sky-400/10 px-2.5 py-1 text-[11px] font-semibold text-sky-200">
            <Sparkles className="size-3" /> GitHub deletes this after 14 days. GitPulse kept it.
          </span>
        </Seq>
        <Seq i={1}>
          <p className="mt-5 text-[17px] text-white/75">Your repositories were viewed</p>
          <Big value={x.views} />
          <p className="text-[17px] text-white/75">times.</p>
        </Seq>
      </div>
      <Seq i={2} className="grid grid-cols-2 gap-2">
        <Tile label="Visitors (daily, summed)" value={comma(x.visitors)} icon={Eye} />
        <Tile label="Clones" value={comma(x.clones)} />
      </Seq>
      <Seq i={3}>
        <Bars values={x.monthly} labels={MONTHS.map((m) => m[0])} hi={x.monthly.indexOf(Math.max(...x.monthly.map((v) => v ?? 0)))} color="#38bdf8" height={90} />
      </Seq>
      <Seq i={4} className="space-y-1.5">
        {x.top_repos[0] && (
          <p className="text-[14px] text-white/75">
            Most viewed: <span className="font-semibold text-white">{x.top_repos[0].name}</span> ({comma(x.top_repos[0].views)})
          </p>
        )}
        <p className="text-[13px] text-white/55">
          Busiest day: {dayLabel(x.peak_day.date)}, {comma(x.peak_day.views)} views
        </p>
        <Since day={x.tracking_since} year={r.year} />
      </Seq>
    </div>
  );
}

function Stars({ r }: { r: PulseRecap }) {
  const s = r.stars!;
  const reduce = useReducedMotion();
  return (
    <div className="relative flex h-full flex-col justify-center gap-6">
      {!reduce &&
        Array.from({ length: 9 }, (_, k) => (
          <motion.span
            key={k}
            className="pointer-events-none absolute text-amber-300"
            style={{ left: `${8 + ((k * 37) % 84)}%`, bottom: "-6%" }}
            initial={{ y: 0, opacity: 0, rotate: 0 }}
            animate={{ y: -620, opacity: [0, 0.9, 0], rotate: 160 }}
            transition={{ duration: 5 + (k % 3), repeat: Infinity, delay: k * 0.55, ease: "easeOut" }}
          >
            <Star className="size-3.5 fill-current" />
          </motion.span>
        ))}
      <div>
        <Kicker>Stars</Kicker>
        <Seq i={1}>
          <p className="mt-4 text-[17px] text-white/75">You earned</p>
          <Big value={s.gained} prefix="+" className="bg-gradient-to-r from-amber-200 to-orange-400 bg-clip-text text-transparent" />
          <p className="text-[17px] text-white/75">new stars, for {comma(s.total)} in all.</p>
        </Seq>
      </div>
      <Seq i={2}>
        <GrowthLine values={s.by_month} color="#fbbf24" />
      </Seq>
      {s.top_repos.length > 0 && (
        <Seq i={3} className="space-y-2">
          {s.top_repos.map((t, k) => (
            <div key={t.name} className="flex items-center justify-between rounded-xl border border-white/10 bg-white/[0.05] px-3.5 py-2.5">
              <span className="truncate text-[14px] font-medium text-white">
                <span className="mr-2 text-white/40">{k + 1}</span>
                {t.name}
              </span>
              <span className="tnum shrink-0 text-[14px] font-semibold text-amber-300">+{comma(t.gained)}</span>
            </div>
          ))}
        </Seq>
      )}
    </div>
  );
}

function Audience({ r }: { r: PulseRecap }) {
  const a = r.audience!;
  const reduce = useReducedMotion();
  return (
    <div className="flex h-full flex-col justify-center gap-7">
      <div>
        <Kicker>Your people</Kicker>
        <Seq i={1}>
          <p className="mt-4 text-[17px] text-white/75">New followers this year</p>
          <Big value={a.gained} prefix="+" />
        </Seq>
      </div>
      <Seq i={2} className="relative mx-auto flex size-44 items-center justify-center">
        {!reduce &&
          [0, 1, 2, 3].map((k) => (
            <motion.span
              key={k}
              className="absolute inset-0 rounded-full border border-pink-300/40"
              initial={{ scale: 0.3, opacity: 0.8 }}
              animate={{ scale: 1.15, opacity: 0 }}
              transition={{ duration: 3, repeat: Infinity, delay: k * 0.75, ease: "easeOut" }}
            />
          ))}
        <div className="relative flex size-24 flex-col items-center justify-center rounded-full bg-gradient-to-br from-pink-500 to-violet-600 shadow-[0_0_60px_-10px_rgba(236,72,153,0.8)]">
          <Users className="size-5 text-white/90" />
          <span className="tnum text-[22px] font-bold text-white">{comma(a.followers)}</span>
          <span className="text-[10px] text-white/80">followers</span>
        </div>
      </Seq>
      <Seq i={3} className="grid grid-cols-3 gap-2">
        <Tile label="Lost" value={comma(a.lost)} />
        <Tile label="Net" value={`${a.net >= 0 ? "+" : ""}${comma(a.net)}`} />
        <Tile label="Profile views" value={a.profile_views === null ? "Not set up" : comma(a.profile_views)} />
      </Seq>
      <Seq i={4}>
        <Since day={a.tracking_since} year={r.year} />
      </Seq>
    </div>
  );
}

function Languages({ r }: { r: PulseRecap }) {
  const reduce = useReducedMotion();
  const langs = r.repositories.languages;
  return (
    <div className="flex h-full flex-col justify-center gap-7">
      <div>
        <Kicker>What you wrote</Kicker>
        <Seq i={1}>
          <p className="mt-4 text-[17px] text-white/75">Your top language</p>
          <p className="text-[clamp(44px,14cqw,72px)] leading-none font-extrabold tracking-[-0.04em]" style={{ color: languageColor(langs[0].name) }}>
            {langs[0].name}
          </p>
        </Seq>
      </div>
      <Seq i={2}>
        <div className="flex h-4 w-full overflow-hidden rounded-full bg-white/10">
          {langs.map((l, k) => (
            <motion.div
              key={l.name}
              style={{ width: `${l.share * 100}%`, background: languageColor(l.name), transformOrigin: "left" }}
              initial={reduce ? false : { scaleX: 0 }}
              animate={{ scaleX: 1 }}
              transition={{ duration: 0.8, delay: 0.6 + k * 0.18, ease: EASE }}
            />
          ))}
        </div>
        <ul className="mt-5 space-y-2.5">
          {langs.map((l) => (
            <li key={l.name} className="flex items-center gap-2.5 text-[14px]">
              <span className="size-2.5 rounded-full" style={{ background: languageColor(l.name) }} />
              <span className="font-medium text-white">{l.name}</span>
              <span className="tnum ml-auto text-white/60">{Math.round(l.share * 1000) / 10}%</span>
            </li>
          ))}
        </ul>
      </Seq>
      {r.repositories.created > 0 && (
        <Seq i={3}>
          <p className="text-[14px] text-white/75">
            And you started <span className="font-semibold text-white">{comma(r.repositories.created)}</span> new{" "}
            {r.repositories.created === 1 ? "repository" : "repositories"}.
          </p>
        </Seq>
      )}
    </div>
  );
}

function Archetype({ r }: { r: PulseRecap }) {
  const a = ARCHETYPES[r.archetype.key];
  const reduce = useReducedMotion();
  return (
    <div className="flex h-full flex-col items-center justify-center text-center" style={{ perspective: 900 }}>
      <Kicker>Your GitHub personality</Kicker>
      <motion.div
        className="relative mt-8 w-full rounded-[28px] p-[1.5px]"
        style={{ background: `linear-gradient(135deg, ${a.from}, ${a.to})` }}
        initial={reduce ? false : { rotateY: -90, opacity: 0, scale: 0.85 }}
        animate={{ rotateY: 0, opacity: 1, scale: 1 }}
        transition={{ duration: 1.1, delay: 0.7, ease: EASE }}
      >
        <motion.div
          className="pointer-events-none absolute -inset-6 -z-10 rounded-[40px] blur-3xl"
          style={{ background: `linear-gradient(135deg, ${a.from}, ${a.to})` }}
          animate={reduce ? undefined : { opacity: [0.35, 0.6, 0.35] }}
          transition={{ duration: 2.6, repeat: Infinity }}
        />
        <div className="rounded-[27px] bg-[#0a0b10]/90 px-6 py-10">
          <Sparkles className="mx-auto size-7" style={{ color: a.from }} />
          <p
            className="mt-4 bg-clip-text text-[clamp(30px,10cqw,44px)] leading-tight font-extrabold tracking-[-0.03em] text-transparent"
            style={{ backgroundImage: `linear-gradient(135deg, ${a.from}, ${a.to})` }}
          >
            {a.title}
          </p>
          <p className="mt-2 text-[15px] font-medium text-white/80">{a.tagline}</p>
        </div>
      </motion.div>
      <Seq i={6}>
        <p className="mt-7 max-w-[30ch] text-[15px] text-white/75">{r.archetype.reason}</p>
      </Seq>
    </div>
  );
}

function Finale({ r, svg, png }: { r: PulseRecap; svg: string | null; png: () => Promise<Blob> }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-5" onPointerDown={(e) => e.stopPropagation()}>
      <Kicker>That was {r.year}</Kicker>
      <Seq i={1} className="w-[78%]">
        <ShareCardPreview svg={svg} className="shadow-[0_30px_80px_-20px_rgba(0,0,0,0.9)]" />
      </Seq>
      <Seq i={2} className="w-full">
        <ShareActions recap={r} png={png} compact />
      </Seq>
    </div>
  );
}

// ── The player ─────────────────────────────────────────────────────────────

export function PulseStory({
  recap: r,
  profile,
  cardSvg,
  png,
}: {
  recap: PulseRecap;
  profile?: Profile;
  cardSvg: string | null;
  png: () => Promise<Blob>;
}) {
  const reduce = useReducedMotion();
  const slides = useMemo<Slide[]>(() => {
    const c = r.contributions;
    const list: (Slide | false)[] = [
      { key: "intro", glow: ["#6366f1", "#8b5cf6"], duration: 4200, body: <Intro r={r} profile={profile} /> },
      !!c && c.total > 0 && { key: "contributions", glow: ["#4f46e5", "#22d3ee"], duration: 7500, body: <Contributions r={r} /> },
      !!c && c.active_days > 0 && { key: "calendar", glow: ["#4338ca", "#22c55e"], duration: 7500, body: <Calendar r={r} /> },
      !!c && c.busiest_weekday !== null && c.total > 0 && { key: "rhythm", glow: ["#7c3aed", "#db2777"], duration: 6500, body: <Rhythm r={r} /> },
      !!r.reach && { key: "reach", glow: ["#0284c7", "#4f46e5"], duration: 8000, body: <Reach r={r} /> },
      !!r.stars && r.stars.gained > 0 && { key: "stars", glow: ["#d97706", "#b45309"], duration: 7500, body: <Stars r={r} /> },
      !!r.audience && { key: "audience", glow: ["#db2777", "#7c3aed"], duration: 7000, body: <Audience r={r} /> },
      r.repositories.languages.length > 0 && { key: "languages", glow: ["#0d9488", "#4f46e5"], duration: 6500, body: <Languages r={r} /> },
      { key: "archetype", glow: [ARCHETYPES[r.archetype.key].from, ARCHETYPES[r.archetype.key].to], duration: 7500, body: <Archetype r={r} /> },
      { key: "finale", glow: ["#4f46e5", "#16a34a"], duration: null, body: <Finale r={r} svg={cardSvg} png={png} /> },
    ];
    return list.filter(Boolean) as Slide[];
  }, [r, profile, cardSvg, png]);

  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const [held, setHeld] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const press = useRef<{ t: number; x: number } | null>(null);

  // A new recap (another year) starts from the top.
  useEffect(() => setIndex(0), [r.year]);
  const go = useCallback((step: number) => setIndex((i) => Math.min(slides.length - 1, Math.max(0, i + step))), [slides.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLElement && e.target.closest("input, textarea, select, [contenteditable]")) return;
      if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === " " && stage.current?.contains(document.activeElement)) {
        e.preventDefault();
        setPaused((p) => !p);
      } else return;
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [go]);

  const slide = slides[Math.min(index, slides.length - 1)];
  const running = !paused && !held;

  return (
    <div
      ref={stage}
      tabIndex={0}
      role="region"
      aria-roledescription="story"
      aria-label={`Year in Pulse ${r.year}, slide ${index + 1} of ${slides.length}`}
      className="relative mx-auto select-none overflow-hidden rounded-[28px] border border-white/10 bg-[#06070b] shadow-[0_40px_120px_-30px_rgba(79,70,229,0.55)] outline-none focus-visible:ring-2 focus-visible:ring-indigo-lift"
      style={{ height: "min(780px, calc(100dvh - 190px))", minHeight: 600, aspectRatio: "9 / 16", maxWidth: "100%", containerType: "inline-size" }}
      onPointerDown={(e) => {
        press.current = { t: performance.now(), x: e.clientX };
        setHeld(true);
      }}
      onPointerUp={(e) => {
        setHeld(false);
        const p = press.current;
        press.current = null;
        if (!p || performance.now() - p.t > 280) return; // a hold, not a tap
        const box = stage.current!.getBoundingClientRect();
        go(e.clientX - box.left < box.width * 0.33 ? -1 : 1);
      }}
      onPointerLeave={() => {
        setHeld(false);
        press.current = null;
      }}
    >
      {/* Drifting glow, recoloured per slide. */}
      <motion.div
        className="pointer-events-none absolute -top-1/4 -left-1/3 size-[110%] rounded-full blur-[90px]"
        animate={{ backgroundColor: slide.glow[0], x: reduce ? 0 : [0, 40, 0], y: reduce ? 0 : [0, 30, 0] }}
        transition={{ backgroundColor: { duration: 1.2 }, x: { duration: 14, repeat: Infinity }, y: { duration: 11, repeat: Infinity } }}
        style={{ opacity: 0.38 }}
      />
      <motion.div
        className="pointer-events-none absolute -right-1/3 -bottom-1/4 size-[100%] rounded-full blur-[100px]"
        animate={{ backgroundColor: slide.glow[1], x: reduce ? 0 : [0, -36, 0], y: reduce ? 0 : [0, -24, 0] }}
        transition={{ backgroundColor: { duration: 1.2 }, x: { duration: 16, repeat: Infinity }, y: { duration: 13, repeat: Infinity } }}
        style={{ opacity: 0.3 }}
      />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(ellipse_at_center,transparent_40%,rgba(0,0,0,0.55))]" />

      {/* Progress: one bar per slide. The running bar's CSS animation is the timer. */}
      <div className="absolute inset-x-4 top-4 z-20 flex gap-1">
        {slides.map((s, i) => (
          <div key={s.key} className="h-[3px] flex-1 overflow-hidden rounded-full bg-white/20">
            {i < index || (i === index && s.duration === null) ? (
              <div className="h-full w-full bg-white" />
            ) : i === index ? (
              <div
                key={`${r.year}-${index}`}
                className="h-full w-full origin-left bg-white"
                style={{
                  animation: `pulse-progress ${s.duration}ms linear forwards`,
                  animationPlayState: running ? "running" : "paused",
                }}
                onAnimationEnd={() => go(1)}
              />
            ) : null}
          </div>
        ))}
      </div>

      <div className="absolute inset-x-4 top-8 z-20 flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-white/70">
          <span className="relative flex size-1.5">
            <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75" />
            <span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
          </span>
          GitPulse · {r.year}
        </span>
        <button
          type="button"
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onClick={() => setPaused((p) => !p)}
          className="flex size-8 items-center justify-center rounded-full text-white/80 hover:bg-white/10"
          aria-label={paused ? "Play" : "Pause"}
        >
          {paused ? <Play className="size-4 fill-current" /> : <Pause className="size-4 fill-current" />}
        </button>
      </div>

      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={`${r.year}-${slide.key}`}
          className="relative z-10 h-full px-6 pt-16 pb-8"
          initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 1.04, filter: "blur(10px)" }}
          animate={{ opacity: 1, scale: 1, filter: "blur(0px)" }}
          exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.97, filter: "blur(8px)" }}
          transition={{ duration: 0.45, ease: EASE }}
        >
          {slide.body}
        </motion.div>
      </AnimatePresence>

      {held && !paused && (
        <div className="pointer-events-none absolute inset-x-0 bottom-5 z-20 text-center text-[11px] font-medium text-white/60">Paused</div>
      )}
    </div>
  );
}
