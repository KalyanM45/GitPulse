import type { Metadata } from "next";
import { Check, Gift, LogOut, UserCheck, X } from "lucide-react";
import Link from "next/link";
import { Email, Highlights, LegalPage, Out, Section, Sections } from "@/components/legal/prose";
import { OPERATOR } from "@/lib/legal";

export const metadata: Metadata = { title: "Terms", description: "The rules for using GitPulse." };

const DO = ["Connect only a GitHub account you control", "Keep your sign-in safe", "Follow GitHub's own terms"];
const DONT = [
  "Harass, spam or profile people, including those who unfollowed or unstarred you",
  "Sell or scrape other people's data",
  "Break into accounts, dodge limits or disrupt the service",
];

function Rules({ title, items, ok }: { title: string; items: string[]; ok?: boolean }) {
  const Icon = ok ? Check : X;
  return (
    <div className="rounded-panel border border-hairline bg-surface p-5">
      <h3 className="text-[13.5px] font-medium text-ink">{title}</h3>
      <ul className="mt-3 space-y-2.5">
        {items.map((t) => (
          <li key={t} className="flex gap-2.5 text-[13px] leading-relaxed">
            <Icon className={`mt-[3px] size-3.5 shrink-0 ${ok ? "text-positive" : "text-negative"}`} aria-hidden />
            {t}
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function TermsPage() {
  return (
    <LegalPage tab="Terms" title="Terms" lead="The rules for using GitPulse.">
      <Highlights
        items={[
          { icon: Gift, title: "Free to use", body: "Paid plans aren't on sale. Prices and refunds will be shown here first." },
          { icon: UserCheck, title: "13 and over", body: "With a parent or guardian's permission if you're under 18." },
          { icon: LogOut, title: "Leave any time", body: "Your data stays yours. Delete your account in Settings." },
        ]}
      />
      <Sections>
        <Section title="Agreement">
          <p>
            GitPulse is run by {OPERATOR.name}, {OPERATOR.place}. By making an account or using GitPulse, you agree to these
            terms and the{" "}
            <Link href="/privacy" className="text-ink underline decoration-ink-3/60 underline-offset-2 hover:text-indigo-lift">
              Privacy Policy
            </Link>
            . If you&apos;re under 18, your parent or guardian agrees for you.
          </p>
        </Section>
        <Section title="The service">
          <p>
            GitPulse reads your GitHub account on a schedule and shows its history. You let us store and process your data
            only to do that. Figures can be late, incomplete or wrong, and a follow, unfollow or removed star is dated the
            day we noticed it.
          </p>
          <p>GitPulse is independent: not affiliated with, sponsored by or endorsed by GitHub.</p>
        </Section>
        <Section title="Fair use">
          <div className="grid gap-4 sm:grid-cols-2">
            <Rules title="Please do" items={DO} ok />
            <Rules title="Please don't" items={DONT} />
          </div>
          <p className="text-[13px] text-ink-3">Accounts that break these rules or the law may be limited or closed.</p>
        </Section>
        <Section id="refunds" title="Price and refunds">
          <p>
            GitPulse is free. Prices, cancellation and refund terms will be published here before anyone can pay. Tips
            through Buy Me a Coffee are voluntary, buy nothing in GitPulse, and follow that site&apos;s terms.
          </p>
        </Section>
        <Section title="Open source">
          <p>
            The code is under the <Out href="https://github.com/KalyanM45/GitPulse/blob/main/LICENSE">MIT License</Out>.
            These terms cover this hosted service, not copies you run yourself.
          </p>
        </Section>
        <Section title="No guarantees">
          <p>
            GitPulse is provided as it is. It may be unavailable, change or end, and history may be lost. As far as the law
            allows, {OPERATOR.name} isn&apos;t liable for indirect losses, or for lost data, profit or business. Nothing here
            limits rights the law protects, including your rights as a consumer.
          </p>
        </Section>
        <Section title="Changes and law">
          <p>
            Important changes are announced in the app first. The laws of India apply, with disputes heard in Visakhapatnam,
            unless your local law lets you use your own courts. Please write to <Email /> first, so we can try to fix it.
          </p>
        </Section>
      </Sections>
    </LegalPage>
  );
}
