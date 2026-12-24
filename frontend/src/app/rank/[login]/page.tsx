import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { RankResult } from "@/components/rank/rank-result";
import { BASE_PATH } from "@/lib/base-path";
import { readLogin, readLook } from "@/lib/rank-card";

type Props = { params: Promise<{ login: string }>; searchParams: Promise<{ style?: string | string[]; color?: string | string[] }> };

async function read({ params, searchParams }: Props) {
  const login = readLogin((await params).login);
  const { style, color } = await searchParams;
  return login ? { login, look: readLook(String(style ?? ""), String(color ?? "")) } : null;
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const page = await read(props);
  if (!page) return {};
  const { login, look } = page;
  const title = `@${login} on GitHub: where do you stand?`;
  const description = "See where any GitHub account ranks by followers. Type your username, no sign-up.";
  const image = {
    url: `${BASE_PATH}/rank/${login}/card?style=${look.style}&color=${look.color}`,
    width: 1600,
    height: 900,
    alt: `GitHub rank card of @${login}`,
  };
  return {
    title,
    description,
    openGraph: { title, description, type: "website", images: [image] },
    twitter: { card: "summary_large_image", title, description, images: [image] },
    // People's cards are for sharing, not for search results.
    robots: { index: false, follow: true },
  };
}

export default async function RankLoginPage(props: Props) {
  const page = await read(props);
  if (!page) notFound();
  return <RankResult key={page.login.toLowerCase()} login={page.login} first={page.look} />;
}
