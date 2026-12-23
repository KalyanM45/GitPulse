"use client";

import { Minus, Plus } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { authMessage } from "@/lib/auth";

const WIDTH = 620; // the emails are 560 wide, plus their margin
const MAX = 1.5;

/** An email as it will look, whole inside the card. Zooming (the buttons, or Ctrl and
 *  the wheel) stays inside it. `children`: more rows above the subject (dt and dd). */
export function EmailPreview({
  title,
  subject,
  html,
  error,
  children,
}: {
  title: string;
  subject?: string;
  html?: string;
  error?: unknown;
  children?: ReactNode;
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
  }, [error]);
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
  }, [change, error]);

  return (
    <Panel className="overflow-hidden xl:sticky xl:top-6">
      <PanelHeader
        title="Preview"
        description={title}
        action={
          <div role="group" aria-label="Zoom the preview" className="flex items-center gap-1">
            <Button variant="ghost" size="sm" aria-label="Zoom out" onClick={() => change(-0.1)} disabled={zoom === null}>
              <Minus className="size-3.5" />
            </Button>
            <span aria-live="polite" className="w-10 text-center text-[12.5px] text-ink-2 tabular-nums">
              {Math.round(scale * 100)}%
            </span>
            <Button variant="ghost" size="sm" aria-label="Zoom in" onClick={() => change(0.1)} disabled={scale >= MAX}>
              <Plus className="size-3.5" />
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setZoom(null)} disabled={zoom === null}>
              Fit
            </Button>
          </div>
        }
      />
      <dl className="grid grid-cols-[4.5rem_1fr] gap-y-1 border-t border-hairline px-6 py-3 text-[12.5px]">
        {children}
        <dt className="text-ink-3">Subject</dt>
        <dd className="font-medium break-words text-ink">{subject || "No subject yet"}</dd>
      </dl>
      {error ? (
        <div className="px-6 pb-6">
          <FormAlert>{authMessage(error)}</FormAlert>
        </div>
      ) : (
        <div
          ref={box}
          role="region"
          aria-label="Email preview"
          tabIndex={0}
          className="flex h-[30rem] overflow-auto border-t border-hairline bg-[#f1f1f3] outline-none focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-2 xl:h-[calc(100dvh-20rem)] xl:min-h-[24rem]"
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
      )}
    </Panel>
  );
}
