import { Activity } from "lucide-react";
import { cn } from "@/lib/utils";

/** The app's mark: the pulse line in the accent, on a plain square. No gradient, no glow. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        "flex size-7 items-center justify-center rounded-[6px] border border-hairline-strong bg-elevated",
        className,
      )}
    >
      <Activity className="size-3.5 text-indigo-lift" strokeWidth={2.25} />
    </span>
  );
}
