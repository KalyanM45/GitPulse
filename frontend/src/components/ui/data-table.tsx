"use client";

import { AnimatePresence, motion } from "framer-motion";
import { ChevronLeft, ChevronRight, ChevronsUpDown, ChevronDown, ChevronUp } from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Button } from "./button";
import { Skeleton } from "./primitives";

export interface Column<T> {
  id: string;
  header: ReactNode;
  /** Initial width in px. Omit for the flexible column (there should be exactly one). */
  width?: number;
  minWidth?: number;
  align?: "left" | "right";
  /** false: left out on phones (under 640px), where the table fits the screen
   *  instead of scrolling sideways. */
  mobile?: boolean;
  /** Width on phones, when narrower than `width`. */
  mobileWidth?: number;
  cell: (row: T, index: number) => ReactNode;
  /** The column's sort state, for screen readers (aria-sort on the header). */
  sort?: "ascending" | "descending" | "none";
  /** Read out for a header with no visible text (an icon-only column). */
  srLabel?: string;
}

/**
 * Enterprise table: sticky header, drag-to-resize columns, rounded row hover.
 *
 * Rows are <div role="row"> rather than <tr> — a real <table> can't do rounded,
 * independently-transformed rows without fighting border-collapse. Roles keep it
 * announced correctly to screen readers.
 */
export function DataTable<T>({
  columns: allColumns,
  rows,
  loading,
  skeletonRows = 8,
  empty,
  onRowClick,
  rowKey,
}: {
  columns: Column<T>[];
  rows: T[];
  loading?: boolean;
  skeletonRows?: number;
  empty?: ReactNode;
  onRowClick?: (row: T) => void;
  rowKey: (row: T, index: number) => string;
}) {
  // Phones get only the columns that fit, so nothing is cut off at the edge.
  const narrow = useNarrow();
  const columns = narrow ? allColumns.filter((c) => c.mobile !== false) : allColumns;
  const [widths, setWidths] = useState<Record<string, number>>(() =>
    Object.fromEntries(columns.filter((c) => c.width).map((c) => [c.id, c.width!])),
  );
  const drag = useRef<{ id: string; startX: number; startW: number } | null>(null);

  const onPointerDown = useCallback(
    (e: React.PointerEvent, col: Column<T>) => {
      e.preventDefault();
      e.stopPropagation();
      drag.current = {
        id: col.id,
        startX: e.clientX,
        startW: widths[col.id] ?? col.width ?? 160,
      };
    },
    [widths],
  );

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const d = drag.current;
      if (!d) return;
      const col = columns.find((c) => c.id === d.id);
      const min = col?.minWidth ?? 80;
      setWidths((w) => ({ ...w, [d.id]: Math.max(min, d.startW + (e.clientX - d.startX)) }));
    };
    const up = () => {
      drag.current = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [columns]);

  // The flexible column keeps its minWidth: with minmax(0,1fr) it shrank to
  // nothing on phones, where the fixed columns already fill the scroll width.
  const flexMin = (c: Column<T>) => c.minWidth ?? 200;
  const template = columns
    .map((c) => {
      const w = narrow ? (c.mobileWidth ?? c.width) : (widths[c.id] ?? c.width);
      return w ? `${w}px` : narrow ? "minmax(0,1fr)" : `minmax(${flexMin(c)}px,1fr)`;
    })
    .join(" ");
  // Wide enough for every column, the gaps (gap-4) and the row padding; narrower
  // screens scroll sideways instead of squeezing a column away.
  const minTableWidth =
    columns.reduce((sum, c) => sum + (widths[c.id] ?? c.width ?? flexMin(c)), 0) + 16 * (columns.length - 1) + 56;

  return (
    <div className="overflow-x-auto">
      <div role="table" style={{ minWidth: narrow ? undefined : minTableWidth }}>
        {/* Header */}
        <div
          role="row"
          className={cn(
            "sticky top-0 z-10 grid items-center gap-4 px-5 py-3",
            "border-b border-hairline bg-surface/80 backdrop-blur-xl",
            "text-[11px] font-medium tracking-wider text-ink-3 uppercase",
          )}
          style={{ gridTemplateColumns: template }}
        >
          {columns.map((col, i) => (
            <div
              key={col.id}
              role="columnheader"
              aria-sort={col.sort}
              className={cn(
                "relative flex items-center",
                col.align === "right" && "justify-end",
              )}
            >
              <span className="truncate">{col.header}</span>
              {col.srLabel && <span className="sr-only">{col.srLabel}</span>}
              {i < columns.length - 1 && !narrow && (
                <span
                  onPointerDown={(e) => onPointerDown(e, col)}
                  role="separator"
                  aria-orientation="vertical"
                  aria-label={`Resize column`}
                  className={cn(
                    "absolute -right-2 z-20 h-5 w-4 cursor-col-resize",
                    "after:absolute after:top-0 after:left-1/2 after:h-full after:w-px",
                    "after:bg-hairline after:transition-colors hover:after:bg-indigo-lift",
                  )}
                />
              )}
            </div>
          ))}
        </div>

        {/* Body */}
        <div role="rowgroup" className="p-2">
          {loading ? (
            Array.from({ length: skeletonRows }).map((_, i) => (
              <div
                key={i}
                aria-hidden
                className="grid items-center gap-4 px-3 py-3"
                style={{ gridTemplateColumns: template }}
              >
                {columns.map((c) => (
                  <Skeleton key={c.id} className="h-5" />
                ))}
              </div>
            ))
          ) : rows.length === 0 ? (
            // Inside a table, a message still has to sit in a row and cell.
            <div role="row">
              <div role="cell">{empty}</div>
            </div>
          ) : (
            <AnimatePresence initial={false} mode="popLayout">
              {rows.map((row, i) => (
                <motion.div
                  key={rowKey(row, i)}
                  role="row"
                  layout
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 0.28, delay: Math.min(i * 0.018, 0.2), ease: [0.16, 1, 0.3, 1] }}
                  onClick={onRowClick ? () => onRowClick(row) : undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  onKeyDown={
                    onRowClick
                      ? (e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            onRowClick(row);
                          }
                        }
                      : undefined
                  }
                  className={cn(
                    "grid items-center gap-4 border-b border-hairline px-3 py-2.5 last:border-b-0",
                    "transition-colors duration-200",
                    "hover:bg-white/[0.025]",
                    onRowClick &&
                      "cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-indigo-lift",
                  )}
                  style={{ gridTemplateColumns: template }}
                >
                  {columns.map((col) => (
                    <div
                      key={col.id}
                      role="cell"
                      className={cn("min-w-0", col.align === "right" && "text-right")}
                    >
                      {col.cell(row, i)}
                    </div>
                  ))}
                </motion.div>
              ))}
            </AnimatePresence>
          )}
        </div>
      </div>
    </div>
  );
}

/** Under 640px wide: phones. */
function useNarrow() {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const m = window.matchMedia("(max-width: 639px)");
    const on = () => setNarrow(m.matches);
    on();
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, []);
  return narrow;
}

/* ── Sortable header ───────────────────────────────────────────────────────── */

/**
 * A clickable column header. Cycles asc → desc on repeat clicks.
 *
 * Sorting is applied by the API, not to the rows already on screen — sorting a
 * single page client-side would reorder 20 of 79 repositories and quietly lie
 * about which is really the most-starred.
 */
export function SortHeader<S extends string>({
  label,
  field,
  active,
  order,
  onSort,
  align = "left",
}: {
  label: string;
  field: S;
  active: S;
  order: "asc" | "desc";
  onSort: (field: S, order: "asc" | "desc") => void;
  align?: "left" | "right";
}) {
  const isActive = active === field;
  const next: "asc" | "desc" = isActive && order === "asc" ? "desc" : "asc";

  const Icon = !isActive ? ChevronsUpDown : order === "asc" ? ChevronUp : ChevronDown;

  return (
    <button
      type="button"
      onClick={() => onSort(field, next)}
      aria-label={`Sort by ${label}, ${next}ending`}
      className={cn(
        "group/sort -mx-1.5 flex items-center gap-1 rounded-md px-1.5 py-0.5",
        "text-[11px] font-medium tracking-wider uppercase",
        "transition-colors duration-150",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift",
        align === "right" && "ml-auto flex-row-reverse",
        isActive ? "text-ink" : "text-ink-3 hover:text-ink-2",
      )}
    >
      <span className="truncate">{label}</span>
      <Icon
        className={cn(
          "size-3 shrink-0 transition-opacity",
          isActive ? "text-indigo-lift opacity-100" : "opacity-40 group-hover/sort:opacity-70",
        )}
      />
    </button>
  );
}

/* ── Pagination ────────────────────────────────────────────────────────────── */

/**
 * Pages through a list that is already in memory, so a long table keeps its
 * height instead of growing. Render `pager` right after the list, in the same
 * parent. Goes back to page 1 when the list changes length
 * (a search or filter) or `resetKey` changes (a new sort). `pager` is null when
 * everything fits on one page.
 */
export function usePaged<T>(
  rows: T[],
  perPage = 10,
  resetKey?: unknown,
  { label, className }: { label?: string; className?: string } = {},
) {
  const [page, setPage] = useState(1);
  useEffect(() => setPage(1), [rows.length, resetKey]);
  const pages = Math.max(1, Math.ceil(rows.length / perPage));
  const current = Math.min(page, pages);
  return {
    /** The number of the first row on this page, for numbered lists. */
    from: (current - 1) * perPage + 1,
    shown: rows.slice((current - 1) * perPage, current * perPage),
    pager:
      rows.length > perPage ? (
        <Pagination page={current} perPage={perPage} total={rows.length} onPage={setPage} label={label} className={className} />
      ) : null,
  };
}

export function Pagination({
  page,
  perPage,
  total,
  onPage,
  label = "Pagination",
  className,
}: {
  page: number;
  perPage: number;
  total: number;
  onPage: (p: number) => void;
  /** Names this page list apart from others on the same page. */
  label?: string;
  className?: string;
}) {
  const pages = Math.max(1, Math.ceil(total / perPage));
  if (total === 0) return null;

  return <PagerRow {...{ page, perPage, total, onPage, label, pages, className }} />;
}

/**
 * Keeps a card the same height on a short last page: it remembers the tallest page
 * so far and leaves that much room above the page numbers. It measures where the
 * page numbers sit in their parent, so the list and its pager must share one.
 */
function useHeldHeight(resetKey: string) {
  const spacer = useRef<HTMLDivElement>(null);
  const tallest = useRef({ key: "", height: 0 });
  const [, redraw] = useState(0);
  useLayoutEffect(() => {
    const el = spacer.current;
    const parent = el?.parentElement;
    if (!el || !parent) return;
    // Measuring lays the page out. If a short page made it shorter at that moment,
    // the browser would scroll up, so hold the room open first.
    el.style.height = `${tallest.current.height}px`;
    const box = parent.getBoundingClientRect();
    const height = el.getBoundingClientRect().top - box.top;
    // Rows wrap differently at another width, so start over there.
    const key = `${resetKey}|${Math.round(box.width)}`;
    if (tallest.current.key !== key) tallest.current = { key, height };
    tallest.current.height = Math.max(tallest.current.height, height);
    el.style.height = `${Math.max(0, tallest.current.height - height)}px`;
  });
  useEffect(() => {
    const again = () => redraw((n) => n + 1);
    window.addEventListener("resize", again);
    return () => window.removeEventListener("resize", again);
  }, []);
  return spacer;
}

function PagerRow({
  page,
  perPage,
  total,
  onPage,
  label,
  pages,
  className,
}: {
  page: number;
  perPage: number;
  total: number;
  onPage: (p: number) => void;
  label: string;
  pages: number;
  className?: string;
}) {
  const spacer = useHeldHeight(`${total}|${perPage}`);
  const from = (page - 1) * perPage + 1;
  const to = Math.min(page * perPage, total);

  // Windowed page numbers: always show first/last, and a 3-wide window around current.
  const window_ = new Set<number>([1, pages, page - 1, page, page + 1]);
  const visible = [...window_].filter((p) => p >= 1 && p <= pages).sort((a, b) => a - b);

  return (
    <>
    <div ref={spacer} aria-hidden />
    <nav
      aria-label={label}
      className={cn("flex flex-wrap items-center justify-between gap-4 border-t border-hairline px-5 py-4", className)}
    >
      <p className="tnum text-[13px] text-ink-3">
        <span className="text-ink-2">{from.toLocaleString("en-US")}</span>–
        <span className="text-ink-2">{to.toLocaleString("en-US")}</span> of{" "}
        <span className="text-ink-2">{total.toLocaleString("en-US")}</span>
      </p>

      <div className="flex items-center gap-1">
        <Button
          size="icon"
          variant="ghost"
          onClick={() => onPage(page - 1)}
          disabled={page <= 1}
          aria-label="Previous page"
          className="size-9"
        >
          <ChevronLeft className="size-4" />
        </Button>

        {visible.map((p, i) => {
          const gap = i > 0 && p - visible[i - 1] > 1;
          return (
            <div key={p} className="flex items-center">
              {gap && <span className="px-1.5 text-ink-3">…</span>}
              <button
                onClick={() => onPage(p)}
                aria-current={p === page ? "page" : undefined}
                aria-label={`Page ${p}`}
                className={cn(
                  "tnum size-9 rounded-lg text-[13px] font-medium transition-all duration-200",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift",
                  p === page
                    ? "border border-hairline-strong bg-elevated text-ink"
                    : "text-ink-3 hover:bg-glass hover:text-ink",
                )}
              >
                {p}
              </button>
            </div>
          );
        })}

        <Button
          size="icon"
          variant="ghost"
          onClick={() => onPage(page + 1)}
          disabled={page >= pages}
          aria-label="Next page"
          className="size-9"
        >
          <ChevronRight className="size-4" />
        </Button>
      </div>
    </nav>
    </>
  );
}
