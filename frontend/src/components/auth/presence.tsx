"use client";

import { useEffect } from "react";
import { authApi } from "@/lib/auth";

/** How often the open app checks in while someone is using it. */
const EVERY_MS = 60_000;
/** No mouse, key, touch or scroll for this long: they've stepped away. */
const IDLE_AFTER_MS = 5 * 60_000;

/**
 * Keeps "online" and time spent accurate between page loads. While the tab is
 * visible and someone has used it in the last 5 minutes, it pings the API once
 * a minute; the API counts each 2-minute block with a request as time spent.
 * A hidden or idle tab sends nothing. Shared pages pass their own ping.
 */
export function Presence({ ping: send = authApi.ping }: { ping?: () => Promise<unknown> } = {}) {
  useEffect(() => {
    let lastInput = Date.now();
    let lastPing = 0;
    const onInput = () => {
      lastInput = Date.now();
    };
    const ping = () => {
      const now = Date.now();
      if (document.visibilityState !== "visible" || now - lastInput > IDLE_AFTER_MS) return;
      if (now - lastPing < EVERY_MS - 5_000) return;
      lastPing = now;
      void send().catch(() => {});
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") {
        lastInput = Date.now();
        ping();
      }
    };
    const events = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;
    events.forEach((e) => window.addEventListener(e, onInput, { passive: true }));
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(ping, EVERY_MS);
    return () => {
      events.forEach((e) => window.removeEventListener(e, onInput));
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [send]);
  return null;
}
