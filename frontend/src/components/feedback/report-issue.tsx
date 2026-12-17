"use client";

import { ArrowUpRight, Bug, Lightbulb, MessageSquareWarning } from "lucide-react";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Dialog, DialogContent } from "@/components/ui/overlays";
import { cn } from "@/lib/utils";

const REPO = "https://github.com/KalyanM45/GitPulse";

/**
 * "Report an issue" in the sidebar: two links to GitHub. Bugs go to a new
 * issue, ideas to a new discussion in the Ideas category.
 */
export function ReportIssue() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();

  const bugBody = `**What happened?**\n\n\n**What did you expect?**\n\n\n---\nPage: \`${pathname}\``;
  const links = [
    {
      href: `${REPO}/issues/new?body=${encodeURIComponent(bugBody)}`,
      icon: Bug,
      title: "Report a bug",
      text: "Something broken or wrong? Open an issue on GitHub.",
    },
    {
      href: `${REPO}/discussions/new?category=ideas`,
      icon: Lightbulb,
      title: "Suggest an idea",
      text: "Share it in Discussions, where others can upvote and comment.",
    },
  ];

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={cn(
          "group flex h-8 items-center gap-2 rounded-[6px] px-2.5 text-[12.5px] font-medium",
          "text-ink-3 transition-colors duration-150 hover:bg-white/[0.04] hover:text-ink",
          "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift",
        )}
      >
        <MessageSquareWarning className="size-3.5 shrink-0 text-ink-3 transition-colors group-hover:text-ink-2" />
        Feedback
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          title="Report an issue"
          description="Found a bug or have an idea? Tell us on GitHub."
          className="w-[min(94vw,30rem)]"
        >
          <div className="space-y-2 px-6 py-5">
            {links.map(({ href, icon: Icon, title, text }) => (
              <a
                key={title}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setOpen(false)}
                className={cn(
                  "group flex items-center gap-3.5 rounded-control border border-hairline px-4 py-3.5 transition",
                  "hover:border-indigo-2/50 hover:bg-indigo-2/[0.06]",
                  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift",
                )}
              >
                <Icon className="size-4.5 shrink-0 text-indigo-lift" />
                <span className="min-w-0 flex-1">
                  <span className="block text-[13.5px] font-medium text-ink">{title}</span>
                  <span className="block text-[12.5px] leading-relaxed text-ink-3">{text}</span>
                </span>
                <ArrowUpRight className="size-4 shrink-0 text-ink-3 transition-colors group-hover:text-ink-2" />
              </a>
            ))}
            <p className="pt-2 text-[12px] leading-relaxed text-ink-3">
              Both are public on GitHub, so don&apos;t include private details.
            </p>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
