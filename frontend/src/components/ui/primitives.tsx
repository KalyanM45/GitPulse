"use client";

import { cva, type VariantProps } from "class-variance-authority";
import { Search, X } from "lucide-react";
import {
  forwardRef,
  type HTMLAttributes,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { EmptyArt, type EmptyArtName } from "@/components/ui/empty";
import { cn } from "@/lib/utils";

/* ── Badge ─────────────────────────────────────────────────────────────────── */

const badge = cva(
  "inline-flex items-center gap-1.5 rounded-[4px] border px-1.5 py-px text-[11px] font-medium whitespace-nowrap",
  {
    variants: {
      tone: {
        neutral: "border-hairline-strong bg-transparent text-ink-2",
        brand: "border-indigo-2/30 bg-indigo-2/12 text-indigo-lift",
        positive: "border-positive/25 bg-positive/12 text-positive",
        negative: "border-negative/25 bg-negative/12 text-negative",
        warning: "border-warning/25 bg-warning/12 text-warning",
      },
    },
    defaultVariants: { tone: "neutral" },
  },
);

export interface BadgeProps
  extends HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badge> {}

export function Badge({ className, tone, ...props }: BadgeProps) {
  return <span className={cn(badge({ tone }), className)} {...props} />;
}

/** Status pill with a leading dot — for table rows. */
export function StatusPill({
  tone = "neutral",
  children,
}: {
  tone?: "neutral" | "brand" | "positive" | "negative" | "warning";
  children: ReactNode;
}) {
  const dot = {
    neutral: "bg-ink-3",
    brand: "bg-indigo-lift",
    positive: "bg-positive",
    negative: "bg-negative",
    warning: "bg-warning",
  }[tone];

  return (
    <Badge tone={tone}>
      <span className={cn("size-1.5 rounded-full", dot)} aria-hidden />
      {children}
    </Badge>
  );
}

/* ── Input ─────────────────────────────────────────────────────────────────── */

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(
  function Input({ className, ...props }, ref) {
    return (
      <input
        ref={ref}
        className={cn(
          "h-9 w-full rounded-control border border-hairline-strong bg-base px-3 text-[13px] text-ink",
          "placeholder:text-ink-3",
          "transition-[border-color,box-shadow,background-color] duration-200",
          "hover:border-hairline-strong",
          "focus:border-indigo-2/70 focus:outline-none",
          className,
        )}
        {...props}
      />
    );
  },
);

/** Search field with an icon, a clear button, and an optional busy spinner. */
export function SearchInput({
  value,
  onChange,
  placeholder = "Search…",
  busy,
  className,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  busy?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("relative", className)}>
      <Search
        className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-ink-3"
        aria-hidden
      />
      <Input
        type="search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="pr-10 pl-10 [&::-webkit-search-cancel-button]:hidden"
      />
      {busy ? (
        <span
          className="absolute top-1/2 right-3.5 size-3.5 -translate-y-1/2 animate-spin rounded-full border-2 border-hairline border-t-indigo-lift"
          aria-hidden
        />
      ) : (
        value && (
          <button
            type="button"
            onClick={() => onChange("")}
            aria-label="Clear search"
            className="absolute top-1/2 right-2.5 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-ink-3 transition hover:bg-glass hover:text-ink"
          >
            <X className="size-3.5" />
          </button>
        )
      )}
    </div>
  );
}

/* ── Skeleton ──────────────────────────────────────────────────────────────── */

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn("shimmer rounded-[4px] bg-white/[0.045]", className)}
    />
  );
}

/* ── Empty state ───────────────────────────────────────────────────────────── */

export function EmptyState({
  art,
  title,
  description,
  action,
}: {
  art: EmptyArtName;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-16 text-center">
      <EmptyArt name={art} className="mb-5" />
      <h3 className="text-[14px] font-medium text-ink">{title}</h3>
      {description && (
        <p className="mt-1.5 max-w-sm text-sm leading-relaxed text-ink-3">{description}</p>
      )}
      {action && <div className="mt-6">{action}</div>}
    </div>
  );
}

/* ── Section heading ───────────────────────────────────────────────────────── */

export function PageHeading({
  title,
  description,
  action,
  aside,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  /** Right beside the title, such as an info button */
  aside?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-6">
      <div className="space-y-1">
        <div className="flex h-8 items-center gap-1.5">
          <h1 className="text-[22px] font-semibold tracking-[-0.01em] text-ink">{title}</h1>
          {aside}
        </div>
        {description && (
          <p className="max-w-xl text-[13px] leading-relaxed text-ink-3">{description}</p>
        )}
      </div>
      {action}
    </div>
  );
}
