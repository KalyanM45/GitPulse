"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import { Button } from "./button";
import { Dialog, DialogContent } from "./overlays";

export interface ConfirmOptions {
  title: string;
  /** What will happen, in plain words. */
  body?: ReactNode;
  /** The action itself ("Sign out everywhere"), never just "OK". */
  confirm: string;
  /** Red confirm button, for actions that can't be undone. */
  danger?: boolean;
}

/**
 * An in-app confirmation for consequential actions, in place of window.confirm:
 * the button names the action, Cancel has focus first, Escape cancels.
 *
 *   const [confirm, confirmDialog] = useConfirm();
 *   if (await confirm({ title: "…", confirm: "Sign out" })) …
 *   return <>{confirmDialog}…</>;
 */
export function useConfirm(): [(o: ConfirmOptions) => Promise<boolean>, ReactNode] {
  const [opts, setOpts] = useState<ConfirmOptions | null>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);

  const ask = useCallback((o: ConfirmOptions) => {
    resolver.current?.(false);
    setOpts(o);
    return new Promise<boolean>((resolve) => {
      resolver.current = resolve;
    });
  }, []);

  const answer = (ok: boolean) => {
    resolver.current?.(ok);
    resolver.current = null;
    setOpts(null);
  };

  const dialog = (
    <Dialog open={opts !== null} onOpenChange={(open) => !open && answer(false)}>
      {opts && (
        <DialogContent title={opts.title} onOpenAutoFocus={(e) => e.preventDefault()}>
          {opts.body && <div className="px-6 pt-5 text-[13.5px] leading-relaxed text-ink-2">{opts.body}</div>}
          <div className="flex justify-end gap-2 px-6 py-5">
            <Button size="sm" variant="ghost" onClick={() => answer(false)} autoFocus>
              Cancel
            </Button>
            <Button size="sm" variant={opts.danger ? "danger" : "primary"} onClick={() => answer(true)}>
              {opts.confirm}
            </Button>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );

  return [ask, dialog];
}
