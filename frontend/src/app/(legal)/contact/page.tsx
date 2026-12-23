import type { Metadata } from "next";
import { ArrowUpRight, Bug, Mail, MapPin, ShieldAlert, UserRound } from "lucide-react";
import { LegalPage } from "@/components/legal/prose";
import { Button } from "@/components/ui/button";
import { OPERATOR } from "@/lib/legal";

export const metadata: Metadata = { title: "Contact", description: "Who runs GitPulse and how to reach them." };

const mail = (subject: string) => `mailto:${OPERATOR.email}?subject=${encodeURIComponent(subject)}`;

const TOPICS = [
  { icon: UserRound, title: "Your data", body: "A copy, a correction or removal. No account needed.", href: mail("GitPulse: my data") },
  { icon: ShieldAlert, title: "Security problem", body: "Please email it rather than posting it publicly.", href: mail("GitPulse: security") },
  { icon: Bug, title: "Bug or idea", body: "Open an issue on GitHub. It's public.", href: "https://github.com/KalyanM45/GitPulse/issues" },
];

export default function ContactPage() {
  return (
    <LegalPage tab="Contact" title="Contact" lead="Questions, data requests and problems.">
      <div className="mt-8 grid gap-4 md:grid-cols-2">
        <div className="flex flex-col justify-between gap-8 rounded-panel border border-hairline bg-surface p-6 sm:p-7">
          <div>
            <p className="text-[19px] font-semibold tracking-tight text-ink">{OPERATOR.name}</p>
            <p className="mt-2 flex items-center gap-2 text-[13.5px] text-ink-3">
              <MapPin className="size-4 shrink-0" aria-hidden />
              {OPERATOR.place}
            </p>
            <p className="mt-1.5 flex items-center gap-2 text-[13.5px] text-ink-2">
              <Mail className="size-4 shrink-0 text-ink-3" aria-hidden />
              {OPERATOR.email}
            </p>
          </div>
          <Button asChild variant="primary" className="w-full sm:w-fit">
            <a href={mail("GitPulse")}>
              <Mail className="size-4" />
              Send an email
            </a>
          </Button>
        </div>
        <ul className="divide-y divide-hairline overflow-hidden rounded-panel border border-hairline bg-surface">
          {TOPICS.map(({ icon: Icon, title, body, href }) => (
            <li key={title}>
              <a
                href={href}
                {...(href.startsWith("http") ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                className="group flex items-center gap-4 px-5 py-5 transition-colors hover:bg-elevated"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-control bg-indigo-2/12 text-indigo-lift">
                  <Icon className="size-[18px]" aria-hidden />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-[14px] font-medium text-ink">{title}</span>
                  <span className="mt-0.5 block text-[13px] text-ink-3">{body}</span>
                </span>
                <ArrowUpRight className="size-4 shrink-0 text-ink-3 group-hover:text-ink" aria-hidden />
              </a>
            </li>
          ))}
        </ul>
      </div>
    </LegalPage>
  );
}
