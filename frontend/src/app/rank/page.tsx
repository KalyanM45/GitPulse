import type { Metadata } from "next";
import { RankForm } from "@/components/rank/rank-form";
import { RankTeaser } from "@/components/rank/teaser";
import { BASE_PATH } from "@/lib/base-path";

const title = "Where do you rank on GitHub?";
const description = "Type your GitHub username and see where you stand by followers, in the world and in your country. Free, no sign-up.";
// "-" is nobody's username, so this is the invitation, not a card.
const image = { url: `${BASE_PATH}/rank/-/card`, width: 1600, height: 900, alt: title };

export const metadata: Metadata = {
  title,
  description,
  openGraph: { title, description, type: "website", images: [image] },
  twitter: { card: "summary_large_image", title, description, images: [image] },
};

export default function RankPage() {
  return (
    <div className="flex min-h-[60dvh] flex-col justify-center">
      <h1 className="text-[clamp(2.4rem,7vw,4.4rem)] leading-[1.03] font-semibold tracking-[-0.04em] text-ink">
        Ten followers puts you in the <span className="text-indigo-lift">top 1% of GitHub.</span>
      </h1>
      <p className="mt-6 mb-8 max-w-xl text-[17px] leading-relaxed text-ink-2">
        Nine in ten accounts have none. Type your username and see where you stand.
      </p>
      <RankForm autoFocus />
      <p className="mt-4 max-w-xl text-[13px] leading-relaxed text-ink-3">
        No sign-up. It reads your public profile, by GitHub&apos;s own counts, and forgets it after a day.
      </p>
      <div className="mt-12">
        <RankTeaser />
      </div>
    </div>
  );
}
