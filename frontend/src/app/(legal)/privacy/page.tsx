import type { Metadata } from "next";
import { Activity, Cloud, Database, Eye, Github, Globe, KeyRound, Link2, Mail, RefreshCw, ShieldCheck, Trash2, User, Users } from "lucide-react";
import { Email, Facts, Highlights, LegalPage, Out, Section, Sections } from "@/components/legal/prose";
import { OPERATOR } from "@/lib/legal";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "What GitPulse keeps, why, and how to remove it.",
};

const COMPANIES = [
  { icon: KeyRound, name: "Google Firebase", what: "Sign-in" },
  { icon: Cloud, name: "Amazon Web Services", what: "Server" },
  { icon: Database, name: "MongoDB Atlas", what: "Database" },
  { icon: Globe, name: "Vercel", what: "Website, visitor counts" },
  { icon: Mail, name: "Resend", what: "Sending emails" },
];

export default function PrivacyPage() {
  return (
    <LegalPage tab="Privacy" title="Privacy Policy" lead="What GitPulse keeps, why, and how to remove it.">
      <Highlights
        items={[
          { icon: Eye, title: "Read only", body: "GitPulse reads your GitHub account. It never changes anything there." },
          { icon: ShieldCheck, title: "Never sold", body: "No ads, no advertising trackers, no selling your data." },
          { icon: Trash2, title: "Yours to delete", body: "Delete your account in Settings. It's erased after 30 days." },
        ]}
      />
      <Sections>
        <Section title="What we keep">
          <Facts
            rows={[
              { icon: User, name: "Account", note: "until you delete it", what: "Name, email, time zone and plan. Your password stays with Google Firebase." },
              { icon: KeyRound, name: "GitHub connection", note: "until you disconnect", what: "Your access token, stored encrypted. Your GitHub username, ID and picture stay with your account." },
              { icon: Github, name: "GitHub data", note: "until you delete your account", what: "Profile, followers, following, repositories (private ones too), traffic, stars, contributions, and titles of open issues and pull requests. Never your code." },
              { icon: Activity, name: "Usage", note: "until you delete your account", what: "Sign-ins, time spent, errors you ran into, IP address, browser and device, and a random ID for your browser." },
              { icon: Mail, name: "Emails", note: "until you delete your account", what: "Which emails we sent you, and when. If we invited you, your email address, your GitHub username if we had it, and whether you unsubscribed. Every email that isn't about your sign-in has a link to stop them." },
              { icon: RefreshCw, name: "Sync history", note: "90 days", what: "When your data synced, and whether it worked." },
              { icon: Link2, name: "Shared-page visits", note: "until the page is removed", what: "The same usage details when you open a private shared link." },
            ]}
          />
          <p className="text-[13px] text-ink-3">
            GitHub only shares traffic through its broad <code className="font-mono text-[12.5px] text-ink-2">repo</code>{" "}
            permission. We use it for reading only.
          </p>
        </Section>

        <Section title="Why we use it">
          <p>
            To run the service you signed up for (your consent and our agreement), and to keep it secure, fix problems and
            see how it&apos;s used (our legitimate interest).
          </p>
        </Section>

        <Section title="Who sees it">
          <p>
            You, anyone else signed in with the same GitHub account, and GitPulse&apos;s admins. The public demo shows the
            owner&apos;s own account and the public profiles linked to it. Authorities, only if the law requires it.
          </p>
          <p>These companies handle data for us, sometimes outside your country:</p>
          <ul className="grid gap-px overflow-hidden rounded-panel border border-hairline bg-hairline sm:grid-cols-2">
            {COMPANIES.map(({ icon: Icon, name, what }) => (
              <li key={name} className="flex items-center gap-3.5 bg-surface px-4 py-3.5 sm:px-5 sm:last:odd:col-span-2">
                <Icon className="size-4 shrink-0 text-indigo-lift" aria-hidden />
                <span className="text-[13.5px] font-medium text-ink">{name}</span>
                <span className="ml-auto text-right text-[12.5px] text-ink-3">{what}</span>
              </li>
            ))}
          </ul>
          <p className="text-[13px] text-ink-3">
            Profile pictures load from GitHub, which sees your IP address. If your profile has a komarev view counter, we
            read its number.
          </p>
        </Section>

        <Section title="Not a GitPulse user?">
          <div className="flex gap-3.5 rounded-panel border border-indigo-2/25 bg-indigo-2/8 p-5">
            <Users className="mt-1 size-4 shrink-0 text-indigo-lift" aria-hidden />
            <div className="space-y-2">
              <p>
                You may appear here if you follow, star or work with someone who uses GitPulse, are among the most followed
                people on GitHub, or an admin tracks your public profile. We keep public profile details (username, name,
                picture, company, location, contact details you show) and when a follow or star was noticed or removed.
              </p>
              <p>
                Anyone can type a GitHub username on the rank page. Its card shows public figures only and is deleted after
                a day.
              </p>
              <p>
                To be removed, write to <Email />.
              </p>
            </div>
          </div>
        </Section>

        <Section id="cookies" title="Cookies">
          <p>
            No advertising or tracking cookies. Your browser&apos;s storage keeps you signed in, remembers your choices and
            recognises the same browser. Visitor counts use{" "}
            <Out href="https://vercel.com/docs/analytics/privacy-policy">Vercel Web Analytics</Out>, which works without
            cookies.
          </p>
        </Section>

        <Section title="Deleting your data">
          <p>
            Go to Settings → Delete account. Syncs stop at once and you have 30 days to change your mind. Then your account,
            sign-in, usage and GitHub history are erased. If someone else uses the same GitHub account here, its history
            stays until they delete theirs.
          </p>
          <p>
            We keep only a note that your old sign-ins are invalid, and a log of admin actions without your email.
            Disconnecting GitHub removes the token but keeps your history. You can also remove access{" "}
            <Out href="https://github.com/settings/applications">on GitHub</Out>.
          </p>
        </Section>

        <Section title="Your rights">
          <p>
            Ask for a copy, a correction or removal, object to a use, or withdraw consent: write to <Email /> and
            we&apos;ll answer within 30 days. You can also complain to your data protection authority; in India, that&apos;s the
            Data Protection Board, after writing to us first.
          </p>
        </Section>

        <Section title="Under 18">
          <p>
            You must be at least 13, and have a parent or guardian&apos;s permission if you&apos;re under 18. Parents can ask us
            to delete an account.
          </p>
        </Section>

        <Section title="Security and changes">
          <p>
            Connections and GitHub tokens are encrypted, though no service is perfectly secure. If a breach affects you,
            we&apos;ll tell you as the law requires. Important changes to this page are announced in the app first.
          </p>
          <p className="text-[13px] text-ink-3">
            GitPulse is run by {OPERATOR.name}, {OPERATOR.place}.
          </p>
        </Section>
      </Sections>
    </LegalPage>
  );
}
