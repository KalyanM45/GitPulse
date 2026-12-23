"use client";

import { Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/card";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { authMessage } from "@/lib/auth";

const WIDTH = 620; // the emails are 560 wide, plus their margin
const MAX = 1.5;

/** Both columns of the Emails page fill the screen on wide ones; what's long scrolls inside. */
export const PANE = "flex flex-col overflow-hidden xl:h-[calc(100dvh-15rem)] xl:min-h-[34rem]";

/** One message: which one it is, who it's for, how it looks (or its words, while
 *  editing) and the buttons that send it. The preview shows the whole email; zooming
 *  (the buttons, or Ctrl and the wheel) stays inside it. */
export function EmailMessage({
  picker,
  to,
  from,
  subject,
  html,
  error,
  editor,
  editing = false,
  onEditing,
  children,
}: {
  picker: ReactNode;
  to: ReactNode;
  from: string | null;
  subject?: string;
  html?: string;
  error?: unknown;
  /** The form that changes the words, when they can be changed */
  editor?: ReactNode;
  editing?: boolean;
  onEditing?: (editing: boolean) => void;
  /** The buttons, and what they answered */
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [room, setRoom] = useState({ width: WIDTH, height: 600 });
  const [height, setHeight] = useState(900);
  const [zoom, setZoom] = useState<number | null>(null); // null: fit the card

  const fit = Math.min(1, room.width / WIDTH, room.height / height);
  const scale = zoom ?? fit;
  const change = useCallback(
    (by: number) =>
      setZoom((z) => {
        const next = Math.round(((z ?? fit) + by) * 10) / 10;
        return next <= fit ? null : Math.min(MAX, next);
      }),
    [fit],
  );

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    // Measured without scrollbars, so showing one doesn't change the fit.
    const seen = new ResizeObserver(() => setRoom({ width: el.offsetWidth, height: el.offsetHeight }));
    seen.observe(el);
    return () => seen.disconnect();
  }, [error, editing]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault(); // otherwise the whole page zooms
      change(e.deltaY < 0 ? 0.1 : -0.1);
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, [change, error, editing]);

  return (
    <Panel className={PANE}>
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-5 py-3.5">
        {picker}
        {editor && (
          <Tabs value={editing ? "edit" : "preview"} onValueChange={(v) => onEditing?.(v === "edit")}>
            <TabsList>
              <TabsTrigger value="preview">Preview</TabsTrigger>
              <TabsTrigger value="edit">Edit</TabsTrigger>
            </TabsList>
          </Tabs>
        )}
      </div>
      {editor && editing ? (
        <div className="min-h-0 flex-1 overflow-y-auto border-t border-hairline px-5 py-5">{editor}</div>
      ) : (
        <>
          <dl className="grid shrink-0 grid-cols-[4rem_1fr] gap-y-1 border-t border-hairline px-5 py-3 text-[12.5px]">
            <dt className="text-ink-3">To</dt>
            <dd className="truncate text-ink-2">{to}</dd>
            <dt className="text-ink-3">From</dt>
            <dd className="truncate text-ink-2">GitPulse {from ? `<${from}>` : "(address not set yet)"}</dd>
            <dt className="text-ink-3">Subject</dt>
            <dd className="font-medium break-words text-ink">{subject || "No subject yet"}</dd>
          </dl>
          {error ? (
            <div className="min-h-0 flex-1 px-5 pb-5">
              <FormAlert>{authMessage(error)}</FormAlert>
            </div>
          ) : (
            <div className="relative flex min-h-0 flex-1 flex-col border-t border-hairline">
              <div
                ref={box}
                role="region"
                aria-label="Email preview"
                tabIndex={0}
                className="flex h-[30rem] overflow-auto bg-[#f1f1f3] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-2 xl:h-auto xl:min-h-0 xl:flex-1"
              >
                <div className="m-auto shrink-0 overflow-hidden" style={{ width: WIDTH * scale, height: height * scale }}>
                  {/* No scripts can run in it; same-origin is only for reading its height. */}
                  <iframe
                    ref={frame}
                    title="Email preview"
                    sandbox="allow-same-origin"
                    tabIndex={-1}
                    srcDoc={html ?? ""}
                    onLoad={() => {
                      const doc = frame.current?.contentDocument;
                      if (doc?.body?.firstElementChild) setHeight(Math.ceil(doc.body.getBoundingClientRect().height) + 32);
                    }}
                    className="pointer-events-none block origin-top-left"
                    style={{ width: WIDTH, height, transform: `scale(${scale})` }}
                  />
                </div>
              </div>
              <div
                role="group"
                aria-label="Zoom the preview"
                className="absolute right-4 bottom-4 flex items-center rounded-control border border-hairline-strong bg-elevated p-0.5 shadow-[0_8px_24px_rgba(0,0,0,0.35)]"
              >
                <Button variant="ghost" size="icon" className="size-7" aria-label="Zoom out" onClick={() => change(-0.1)} disabled={zoom === null}>
                  <Minus className="size-3.5" />
                </Button>
                <button
                  type="button"
                  aria-live="polite"
                  title="Fit the whole email"
                  onClick={() => setZoom(null)}
                  className="h-7 w-11 rounded-[5px] text-center text-[12px] text-ink-2 tabular-nums hover:text-ink focus-visible:outline-2 focus-visible:outline-indigo-lift"
                >
                  {Math.round(scale * 100)}%
                </button>
                <Button variant="ghost" size="icon" className="size-7" aria-label="Zoom in" onClick={() => change(0.1)} disabled={scale >= MAX}>
                  <Plus className="size-3.5" />
                </Button>
              </div>
            </div>
          )}
        </>
      )}
      <div className="shrink-0 space-y-3 border-t border-hairline px-5 py-3.5">{children}</div>
    </Panel>
  );
}
