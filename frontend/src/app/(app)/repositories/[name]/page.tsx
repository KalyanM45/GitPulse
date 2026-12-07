"use client";

import { useParams } from "next/navigation";
import { RepoPage } from "@/components/repos/repo-page";

export default function RepositoryPage() {
  const { name } = useParams<{ name: string }>();
  return <RepoPage name={decodeURIComponent(name ?? "")} />;
}
