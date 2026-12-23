import type { LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { LEGAL_UPDATED, OPERATOR } from "@/lib/legal";

const TABS = [
  ["Privacy", "/privacy"],
  ["Terms", "/terms"],
  ["Contact", "/contact"],
] as const;

/**
 * A legal page: tabs to its siblings, a heading, a few cards with the short
 * version, then ruled rows (title on the left, text on the right).
 */
export function LegalPage({
  tab,
  title,
  lead,
  children,
}: {
  tab: (typeof TABS)[number][0];
  title: string;
  lead: string;
  children: ReactNode;
}) {
  return (
    <>
      <nav aria-label="Legal pages" className="flex w-fit gap-1 rounded-control border border-hairline bg-surface p-1">
        {TABS.map(([label, href]) => (
          <Link
            key={href}
            href={href}
            aria-current={label === tab ? "page" : undefined}
            className={cn(
              "rounded-[5px] px-3 py-1.5 text-[13px] font-medium transition-colors",
              label === tab ? "bg-elevated text-ink" : "text-ink-3 hover:text-ink",
            )}
          >
            {label}
          </Link>
        ))}
      </nav>
      <header className="mt-8 flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
        <div>
          <h1 className="text-[clamp(1.9rem,4vw,2.6rem)] leading-tight font-semibold tracking-[-0.03em] text-ink">
            {title}
          </h1>
          <p className="mt-2 text-[15px] text-ink-3">{lead}</p>
        </div>
        {tab !== "Contact" && <p className="font-mono text-[11.5px] text-ink-3">Updated {LEGAL_UPDATED}</p>}
      </header>
      {children}
    </>
  );
}

/** The short version, as cards. */
export function Highlights({ items }: { items: { icon: LucideIcon; title: string; body: string }[] }) {
  return (
    <ul className="mt-8 grid gap-4 sm:grid-cols-3">
      {items.map(({ icon: Icon, title, body }) => (
        <li key={title} className="rounded-panel border border-hairline bg-surface p-5">
          <span className="flex size-9 items-center justify-center rounded-control bg-indigo-2/12 text-indigo-lift">
            <Icon className="size-[18px]" aria-hidden />
          </span>
          <p className="mt-4 text-[14.5px] font-semibold text-ink">{title}</p>
          <p className="mt-1 text-[13px] leading-relaxed text-ink-3">{body}</p>
        </li>
      ))}
    </ul>
  );
}

export function Sections({ children }: { children: ReactNode }) {
  return <div className="mt-10 divide-y divide-hairline border-t border-hairline">{children}</div>;
}

export function Section({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  return (
    <section id={id} className="grid scroll-mt-4 gap-x-10 gap-y-3 py-8 md:grid-cols-[13rem_1fr]">
      <h2 className="text-[15px] font-semibold text-ink">{title}</h2>
      <div className="min-w-0 space-y-3 text-[14px] leading-[1.7] text-ink-2">{children}</div>
    </section>
  );
}

/** Rows of "name, what it is, and a short fact" inside a panel. */
export function Facts({ rows }: { rows: { icon: LucideIcon; name: string; what: ReactNode; note?: string }[] }) {
  return (
    <ul className="divide-y divide-hairline overflow-hidden rounded-panel border border-hairline bg-surface">
      {rows.map(({ icon: Icon, name, what, note }) => (
        <li key={name} className="flex gap-3.5 px-4 py-3.5 sm:px-5">
          <Icon className="mt-[3px] size-4 shrink-0 text-indigo-lift" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4">
              <p className="text-[13.5px] font-medium text-ink">{name}</p>
              {note && <p className="font-mono text-[11.5px] text-ink-3">{note}</p>}
            </div>
            <p className="mt-0.5 text-[13px] leading-relaxed text-ink-3">{what}</p>
          </div>
        </li>
      ))}
    </ul>
  );
}

export function Out({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className="text-ink underline decoration-ink-3/60 underline-offset-2 hover:text-indigo-lift"
      {...(href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
    >
      {children}
    </a>
  );
}

export const Email = () => <Out href={`mailto:${OPERATOR.email}`}>{OPERATOR.email}</Out>;
