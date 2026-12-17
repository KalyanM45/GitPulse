"use client";

import { forwardRef, type HTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The single surface of the app: a flat panel with a 1px line. Depth comes from
 * the fill being one step lighter than the page, nothing else.
 */
export const Panel = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(
  function Panel({ className, children, ...props }, ref) {
    return (
      <div
        ref={ref}
        className={cn(
          // min-w-0: a panel is nearly always a grid/flex child, and those default
          // to min-width:auto — they refuse to shrink below their content's intrinsic
          // width. Recharts' ResponsiveContainer measures wide and feeds that back,
          // which is enough to blow the page out sideways on mobile.
          "relative isolate min-w-0 rounded-panel border border-hairline bg-surface",
          className,
        )}
        {...props}
      >
        {children}
      </div>
    );
  },
);

/** Panel for anything clickable: the line brightens on hover, nothing moves. */
export function LiftPanel({
  children,
  className,
  onClick,
}: {
  children: ReactNode;
  className?: string;
  onClick?: () => void;
}) {
  return (
    <div
      onClick={onClick}
      className={cn(
        "group relative isolate min-w-0 rounded-card border border-hairline bg-surface",
        "transition-colors duration-150",
        onClick && "cursor-pointer hover:border-hairline-strong hover:bg-glass-hover",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function PanelHeader({
  title,
  description,
  action,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-6 pt-5 pb-4", className)}>
      <div className="min-w-0 space-y-0.5">
        <h2 className="text-[14px] font-medium text-ink">{title}</h2>
        {description && (
          <p className="text-[12.5px] leading-relaxed text-ink-3">{description}</p>
        )}
      </div>
      {/* Wraps under the title when there's no room; never wider than the panel. */}
      {action && <div className="max-w-full min-w-0">{action}</div>}
    </div>
  );
}
