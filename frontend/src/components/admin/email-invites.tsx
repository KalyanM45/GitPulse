"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FlaskConical, Send } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Field, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm";
import { Pagination } from "@/components/ui/data-table";
import { Empty } from "@/components/ui/empty";
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger } from "@/components/ui/overlays";
import { Badge, Input, Skeleton } from "@/components/ui/primitives";
import { adminApi, authMessage, type InvitePerson } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { EmailMessage } from "./email-message";

const nameOf = (r: { email: string; login: string }) => r.email || (r.login ? `@${r.login}` : "Deleted account");

/** Invite someone without an account: by email, written from their GitHub activity if known. */
export function Invites() {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ["admin", "invites", page],
    queryFn: () => adminApi.invites(page),
    placeholderData: (previous) => previous,
  });
  const [email, setEmail] = useState("");
  const [login, setLogin] = useState("");
  const [name, setName] = useState("");
  const [person, setPerson] = useState<InvitePerson | null>(null);
  const [version, setVersion] = useState("general");
  const [done, setDone] = useState("");
  const [error, setError] = useState("");
  const [confirm, confirmDialog] = useConfirm();

  const find = useMutation({
    mutationFn: () => adminApi.invitePerson(login),
    onSuccess: (p) => {
      setPerson(p);
      if (p.name) setName(p.name.trim().split(/\s+/)[0]);
      setVersion(p.fits[0]);
      setDone("");
      setError("");
    },
    onError: (e) => {
      setPerson(null);
      setError(authMessage(e));
    },
  });
  const preview = useQuery({
    queryKey: ["admin", "invite-preview", version, name, person],
    queryFn: () => adminApi.previewInvite(version, name, person),
    placeholderData: (previous) => previous,
    staleTime: Infinity,
  });

  const failed = (e: unknown) => {
    setDone("");
    setError(authMessage(e));
  };
  const test = useMutation({
    mutationFn: () => adminApi.testInvite(version, name, person),
    onSuccess: (r) => {
      setError("");
      setDone(`Test sent to ${r.to}.`);
    },
    onError: failed,
  });
  const send = useMutation({
    mutationFn: () => adminApi.sendInvite({ email, login: person?.login ?? "", name, version }),
    onSuccess: (r) => {
      setError("");
      setDone(`Sent to ${r.email}.`);
      setEmail("");
      setLogin("");
      setName("");
      setPerson(null);
      setVersion("general");
      setPage(1);
      qc.invalidateQueries({ queryKey: ["admin", "invites"] });
    },
    onError: failed,
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const ok = await confirm({
      title: `Invite ${email.trim()}?`,
      body: "Only if they agreed to get this email. Resend can close the account for anything else, and your sign-in emails use it too.",
      confirm: "They agreed, send it",
    });
    if (ok) send.mutate();
  };

  const stop = async (id: string, who: string) => {
    const ok = await confirm({
      title: `Never write to ${who} again?`,
      body: "For someone who replied “stop”. The console won't email them again.",
      confirm: "Unsubscribe them",
    });
    if (!ok) return;
    try {
      await adminApi.stopInvites(id);
      qc.invalidateQueries({ queryKey: ["admin", "invites"] });
    } catch (e) {
      setError(authMessage(e));
    }
  };

  if (list.error) return <FormAlert>{authMessage(list.error)}</FormAlert>;
  if (!list.data) return <Skeleton className="h-[36rem] w-full" />;
  const { versions, sent, admins_only, ready, from } = list.data;
  const current = versions.find((v) => v.id === version)!;
  const choices = person ? person.fits.map((id) => versions.find((v) => v.id === id)!) : versions;
  const typed = login.trim() !== "";
  const why = !ready
    ? "Sending isn't set up yet."
    : admins_only
      ? "Only tests to yourself can be sent from this copy."
      : typed && !person
        ? "Press Look up first, or clear the GitHub username."
        : !person && current.needs_github
          ? "This one needs their GitHub username. Its numbers here are made up."
          : "";

  return (
    <>
      {confirmDialog}
      <div className="grid gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="flex min-w-0 flex-col gap-6 xl:h-[calc(100dvh-15rem)] xl:min-h-[34rem]">
          <Panel className="shrink-0">
          <form id="invite" onSubmit={submit} className="space-y-4 px-5 py-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Email" htmlFor="invite-email">
                <Input
                  id="invite-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  maxLength={254}
                  required
                  autoComplete="off"
                  placeholder="sam@example.com"
                />
              </Field>
              <Field label="First name (optional)" htmlFor="invite-name">
                <Input id="invite-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" />
              </Field>
            </div>
            <div className="grid grid-cols-[1fr_auto] items-end gap-3">
              <Field label="GitHub username (optional)" htmlFor="invite-login">
                <Input
                  id="invite-login"
                  value={login}
                  onChange={(e) => {
                    setLogin(e.target.value);
                    if (person) {
                      setPerson(null);
                      setVersion("general");
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key !== "Enter") return;
                    e.preventDefault(); // looks them up instead of sending
                    if (typed) find.mutate();
                  }}
                  maxLength={100}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="octocat"
                />
              </Field>
              <Button type="button" variant="secondary" loading={find.isPending} disabled={!typed} onClick={() => find.mutate()}>
                Look up
              </Button>
            </div>
          </form>
          {person && (
            <div className="border-t border-hairline px-5 py-4">
              <dl className="grid grid-cols-3 gap-x-4 gap-y-3 sm:grid-cols-5">
                {(
                  [
                    ["Active days", person.active],
                    ["Contributions", person.total],
                    ["Top stars", person.repo?.stars ?? 0],
                    ["Repositories", person.repos],
                    ["Followers", person.followers],
                  ] as const
                ).map(([label, n]) => (
                  <div key={label}>
                    <dt className="text-[12px] text-ink-3">{label}</dt>
                    <dd className="text-[15px] font-medium text-ink tabular-nums">{n.toLocaleString()}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}

          </Panel>
          <Panel className="flex min-h-0 flex-1 flex-col overflow-hidden">
            <PanelHeader title="Invited" className="shrink-0 px-5 pt-4 pb-3" />
            {!sent.total ? (
              <Empty compact art="people" title="No invites yet">
                People appear here once you invite them.
              </Empty>
            ) : (
              <>
            <ul className="max-h-[26rem] min-h-0 flex-1 divide-y divide-hairline overflow-y-auto border-t border-hairline xl:max-h-none">
              {sent.items.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 py-2">
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] text-ink">{nameOf(r)}</p>
                    <p className="text-[12.5px] break-words text-ink-3">
                      {r.email && r.login && `@${r.login} · `}
                      {r.version} · {formatDateTime(r.at)} · by {r.by}
                    </p>
                  </div>
                  {r.unsubscribed ? (
                    <Badge tone="neutral">unsubscribed</Badge>
                  ) : (
                    <Button variant="ghost" size="sm" aria-label={`Unsubscribe ${nameOf(r)}`} onClick={() => stop(r.id, nameOf(r))}>
                      Unsubscribe
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <div className="shrink-0">
              <Pagination page={page} perPage={10} total={sent.total} onPage={setPage} label="Invites" />
            </div>
              </>
            )}
          </Panel>
        </div>
        <EmailMessage
          picker={
            <Dropdown>
              <DropdownTrigger asChild>
                <Button variant="secondary" size="sm" className="gap-1.5" aria-label={`Email: ${current.name}`}>
                  {current.name}
                  {person && person.fits[0] === version && <Badge tone="brand">best fit</Badge>}
                  <ChevronDown className="size-3.5 text-ink-3" />
                </Button>
              </DropdownTrigger>
              <DropdownContent align="start">
                {choices.map((v) => (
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
          from={from}
          subject={preview.data?.subject}
          html={preview.data?.html}
          error={preview.error}
        >
          <FormAlert>{error}</FormAlert>
          <div className="flex flex-wrap items-center justify-end gap-2">
            <p role="status" className="min-w-0 flex-1 basis-48 text-[12.5px] text-ink-3">
              {done || why}
            </p>
            <Button variant="secondary" size="sm" className="gap-1.5" onClick={() => test.mutate()} loading={test.isPending} disabled={!ready}>
              {!test.isPending && <FlaskConical className="size-3.5" />} Send me a test
            </Button>
            <Button
              type="submit"
              form="invite"
              variant="primary"
              size="sm"
              className="gap-1.5"
              loading={send.isPending}
              disabled={!!why || !email.trim()}
            >
              {!send.isPending && <Send className="size-3.5" />} Send invite
            </Button>
          </div>
        </EmailMessage>
      </div>
    </>
  );
}
