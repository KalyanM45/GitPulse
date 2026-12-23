import Link from "next/link";
import { cn } from "@/lib/utils";
import { OPERATOR } from "@/lib/legal";

const LINKS = [
  ["Privacy", "/privacy"],
  ["Terms", "/terms"],
  ["Contact", "/contact"],
] as const;

/** One slim line. The landing page leaves exactly this much room (h-14) for it. */
export function SiteFooter({ narrow }: { narrow?: boolean }) {
  return (
    <footer className="relative border-t border-hairline/70">
      <div
        className={cn(
          "mx-auto flex flex-col justify-center gap-x-6 gap-y-1 px-6 py-3 text-[12px] text-ink-3 sm:h-14 sm:flex-row sm:items-center sm:justify-between sm:py-0 lg:px-8",
          narrow ? "max-w-5xl" : "max-w-7xl",
        )}
      >
        <p>© 2026 {OPERATOR.name} · Not affiliated with GitHub</p>
        <nav aria-label="Legal" className="-mx-2 flex">
          {LINKS.map(([label, href]) => (
            <Link key={href} href={href} className="rounded-control px-2 py-1.5 text-ink-2 transition-colors hover:text-ink">
              {label}
            </Link>
          ))}
        </nav>
      </div>
    </footer>
  );
}
