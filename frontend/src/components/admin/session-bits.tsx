"use client";

import { MonitorSmartphone, Smartphone } from "lucide-react";
import { Badge, StatusPill } from "@/components/ui/primitives";
import type { Session } from "@/lib/auth";

export function DeviceIcon({ s }: { s: Session }) {
  const Icon = s.mobile ? Smartphone : MonitorSmartphone;
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-hairline bg-white/[0.03] text-ink-3">
      <Icon className="size-3.5" />
    </span>
  );
}

export function SessionState({ s }: { s: Session }) {
  if (s.ended_at) return <Badge tone="neutral">Ended</Badge>;
  if (s.active) return <StatusPill tone="positive">Active</StatusPill>;
  return <StatusPill tone="neutral">Signed in</StatusPill>;
}
