"use client";

import { useQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { useState } from "react";
import { actionText } from "@/components/admin/actions";
import { FormAlert } from "@/components/auth/auth-ui";
import { Panel } from "@/components/ui/card";
import { Pagination } from "@/components/ui/data-table";
import { EmptyState, Skeleton } from "@/components/ui/primitives";
import { adminApi, authMessage } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";

/** Every change admins made, newest first. Nothing here can be edited or removed. */
export default function ActivityPage() {
  const [page, setPage] = useState(1);
  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "activity", page],
    queryFn: () => adminApi.activity(page),
    placeholderData: (prev) => prev,
  });
  if (error) return <FormAlert>{authMessage(error, "Couldn't load the activity.")}</FormAlert>;

  return (
    <Panel>
      {isLoading ? (
        <div className="space-y-3 p-6">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-10 w-full" />
          ))}
        </div>
      ) : !data?.items.length ? (
        <EmptyState
          icon={<ScrollText className="size-5" />}
          title="Nothing yet"
          description="Changes admins make here are listed from now on."
        />
      ) : (
        <ul className="divide-y divide-hairline">
          {data.items.map((a) => (
            <li key={a.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 py-3">
              <div className="min-w-0">
                <p className="text-[13.5px] break-words text-ink">{actionText(a)}</p>
                <p className="text-[12.5px] break-words text-ink-3">
                  {a.admin} · {a.browser} · {a.ip}
                </p>
              </div>
              <span className="text-[12.5px] text-ink-3">{formatDateTime(a.at)}</span>
            </li>
          ))}
        </ul>
      )}
      {data && data.total > 20 && <Pagination page={page} perPage={20} total={data.total} onPage={setPage} />}
    </Panel>
  );
}
