"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FlaskConical, Send } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Field, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm";
import { usePaged } from "@/components/ui/data-table";
import { Empty } from "@/components/ui/empty";
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from "@/components/ui/overlays";
import { Input, Skeleton, StatusPill } from "@/components/ui/primitives";
import { adminApi, authMessage, type SharedEmailsPage, type SharedPerson } from "@/lib/auth";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EmailMessage } from "./email-message";
import { Avatar } from "./member-bits";

const KEY = ["admin", "shared-emails"];
const firstName = (p: SharedPerson) => p.name.trim().split(/\s+/)[0] ?? "";

/** Write to someone about the page shared with them, until they sign up. */
export function SharedEmails() {
  const { data, error } = useQuery({ queryKey: KEY, queryFn: adminApi.sharedEmails });
  if (error) return <FormAlert>{authMessage(error)}</FormAlert>;
  if (!data) return <Skeleton className="h-[36rem] w-full" />;
  return <Composer data={data} />;
}

function Composer({ data }: { data: SharedEmailsPage }) {
  const qc = useQueryClient();
  const asked = useSearchParams().get("person");
  const start = data.people.find((p) => p.id === asked);
  const [picked, setPicked] = useState(start?.id ?? "");
  const [version, setVersion] = useState(start?.version ?? data.versions[0].id);
  const [email, setEmail] = useState(start?.email ?? "");
  const [name, setName] = useState(start ? firstName(start) : "");
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const [confirm, confirmDialog] = useConfirm();
  const { shown, pager } = usePaged(data.people, 10, undefined, { label: "Shared pages" });

  const person = data.people.find((p) => p.id === picked) ?? null;
  const current = data.versions.find((v) => v.id === version)!;

  const pick = (p: SharedPerson) => {
    setPicked(p.id);
    setVersion(p.version);
    setEmail(p.email);
    setName(firstName(p));
    setDone("");
    setError("");
  };

  const preview = useQuery({
    queryKey: ["admin", "shared-preview", version, name, person?.id],
    queryFn: () => adminApi.previewShared(version, name, person?.id ?? null),
    placeholderData: (previous) => previous,
    staleTime: Infinity,
  });
  const failed = (e: unknown) => {
    setDone("");
    setError(authMessage(e));
  };
  const test = useMutation({
    mutationFn: () => adminApi.testShared(version, name, person?.id ?? null),
    onSuccess: (r) => {
      setError("");
      setDone(`Test sent to ${r.to}. Its button opens the demo, not their page.`);
    },
    onError: failed,
  });
  const send = useMutation({
    mutationFn: () => adminApi.sendShared({ profile: picked, email, name, version }),
    onSuccess: (r) => {
      setError("");
      setDone(`Sent to ${r.email}.`);
      setPicked("");
      setEmail("");
      setName("");
    },
    onError: failed,
    onSettled: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await confirm({
      title: `Email ${email.trim()}?`,
      body:
        "Only if they agreed to get this email. Resend can close the account for anything else, and your sign-in emails use it too." +
        (version === "not_opened" ? " It carries a new link, so any link you sent them before stops working." : ""),
      confirm: "They agreed, send it",
    });
    if (ok) send.mutate();
  };

  const why = !data.ready
    ? "Sending isn't set up yet."
    : data.admins_only
      ? "Only tests to yourself can be sent from this copy."
      : !person
        ? "Pick someone first. The name here is made up."
        : person.unsubscribed
          ? "They unsubscribed, so they can't be written to."
          : person.version !== version
            ? version === "not_opened"
              ? "Their page has been opened already."
              : "Their page hasn't been opened yet."
            : "";

  return (
    <>
      {confirmDialog}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="flex min-w-0 flex-col gap-6 xl:h-[calc(100dvh-15rem)] xl:min-h-[34rem]">
          <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PanelHeader
              title="Shared, not signed up"
              description="People you made a page for on the Shared section."
              className="shrink-0 px-5 pt-4 pb-3"
            />
            {!data.people.length ? (
              <Empty compact art="people" title="Nobody is waiting">
                Share a page with someone in <Link href="/admin/tracked" className="text-indigo-lift hover:text-white">Shared</Link>, and they
                appear here until they sign up.
              </Empty>
            ) : (
              <>
                <ul className="max-h-[26rem] min-h-0 flex-1 divide-y divide-hairline overflow-y-auto border-t border-hairline xl:max-h-none">
                  {shown.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        aria-pressed={p.id === picked}
                        onClick={() => pick(p)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-3 px-5 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-lift",
                          p.id === picked ? "bg-indigo-2/10" : "hover:bg-glass-hover",
                        )}
                      >
                        <Avatar m={{ avatar_url: p.avatar_url || null, name: p.name, email: p.login }} />
                        <span className="min-w-0 flex-1">
                          <span className="flex flex-wrap items-center gap-x-2">
                            <span className="truncate text-[13.5px] font-medium text-ink">{p.name || `@${p.login}`}</span>
                            {p.name && <span className="truncate text-[12.5px] text-ink-3">@{p.login}</span>}
                          </span>
                          <span className="block truncate text-[12.5px] text-ink-3">
                            {p.last_viewed_at ? `Last opened ${relativeTime(p.last_viewed_at)}` : `Shared ${relativeTime(p.added_at)}`}
                            {p.last_email_at && ` · emailed ${relativeTime(p.last_email_at)}`}
                          </span>
                        </span>
                        {p.unsubscribed ? (
                          <StatusPill tone="neutral">Unsubscribed</StatusPill>
                        ) : p.version === "not_joined" ? (
                          <StatusPill tone="brand">Opened</StatusPill>
                        ) : (
                          <StatusPill tone="warning">{p.expired ? "Link expired" : "Not opened"}</StatusPill>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
                {pager && <div className="shrink-0">{pager}</div>}
              </>
            )}
          </Panel>
          <Panel className="shrink-0">
            <form id="shared-email" onSubmit={submit} className="grid gap-4 px-5 py-5 sm:grid-cols-2">
              <Field label="Their email" htmlFor="shared-to">
                <Input
                  id="shared-to"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  maxLength={254}
                  required
                  disabled={!person}
                  autoComplete="off"
                  placeholder={person ? "sam@example.com" : "Pick someone above"}
                />
              </Field>
              <Field label="First name (optional)" htmlFor="shared-name">
                <Input
                  id="shared-name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={80}
                  disabled={!person}
                  autoComplete="off"
                />
              </Field>
            </form>
          </Panel>
        </div>
        <EmailMessage
          picker={
            <Dropdown>
              <DropdownTrigger asChild>
                <Button variant="secondary" size="sm" className="gap-1.5" aria-label={`Email: ${current.name}`}>
                  {current.name} <ChevronDown className="size-3.5 text-ink-3" />
                </Button>
              </DropdownTrigger>
              <DropdownContent align="start">
                {data.versions.map((v) => (
                  <DropdownItem
                    key={v.id}
                    selected={v.id === version}
                    onSelect={() => {
                      setVersion(v.id);
                      setDone("");
                    }}
                  >
                    <span>
                      <span className="block text-ink">{v.name}</span>
                      <span className="block text-[12px] text-ink-3">{v.about}</span>
                    </span>
                  </DropdownItem>
                ))}
              </DropdownContent>
            </Dropdown>
          }
          to={email.trim() || "Nobody yet"}
          from={data.from}
          subject={preview.data?.subject}
          html={preview.data?.html}
          error={preview.error}
        >
          <FormAlert>{error}</FormAlert>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <p role="status" className="min-w-0 flex-1 basis-48 text-[12.5px] text-ink-3">
              {done || why}
            </p>
            <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => test.mutate()} loading={test.isPending} disabled={!data.ready}>
              {!test.isPending && <FlaskConical className="size-3.5" />} Send me a test
            </Button>
            <Button
              type="submit"
              form="shared-email"
              variant="primary"
              size="sm"
              className="gap-1.5"
              loading={send.isPending}
              disabled={!!why || !email.trim()}
            >
              {!send.isPending && <Send className="size-3.5" />} Send email
            </Button>
          </div>
        </EmailMessage>
      </div>
    </>
  );
}
