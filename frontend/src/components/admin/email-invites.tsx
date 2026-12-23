"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy } from "lucide-react";
import { useState, type FormEvent } from "react";
import { Field, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm";
import { Pagination } from "@/components/ui/data-table";
import { Empty } from "@/components/ui/empty";
import { Badge, Input, Skeleton } from "@/components/ui/primitives";
import { adminApi, authMessage, type InvitePerson } from "@/lib/auth";
import { formatDateTime, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";
import { EmailPreview } from "./email-preview";

/** Invites for people without an account: written here, sent from the admin's own mailbox. */
export function Invites() {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const list = useQuery({
    queryKey: ["admin", "invites", page],
    queryFn: () => adminApi.invites(page),
    placeholderData: (previous) => previous,
  });
  const [login, setLogin] = useState("");
  const [name, setName] = useState("");
  const [person, setPerson] = useState<InvitePerson | null>(null);
  const [version, setVersion] = useState("days");
  const [copied, setCopied] = useState<"subject" | "email" | null>(null);
  const [error, setError] = useState("");
  const [confirm, confirmDialog] = useConfirm();

  const find = useMutation({
    mutationFn: () => adminApi.invitePerson(login),
    onSuccess: (p) => {
      setPerson(p);
      setName(p.name.trim().split(/\s+/)[0]);
      setVersion(p.fits[0]);
      setCopied(null);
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

  const copySubject = async () => {
    await navigator.clipboard.writeText(preview.data!.subject);
    setCopied("subject");
  };
  const copyEmail = useMutation({
    mutationFn: async () => {
      // For a person, the server adds their own unsubscribe link and keeps a record.
      const email = person
        ? adminApi.writeInvite(person.login, name, version).then((r) => r.html)
        : Promise.resolve(preview.data!.html);
      // The clipboard is asked for now, while the press still counts, and filled when it arrives.
      await navigator.clipboard.write([
        new ClipboardItem({ "text/html": email.then((html) => new Blob([html], { type: "text/html" })) }),
      ]).catch(async (e) => {
        await email; // its own error says more
        throw e;
      });
    },
    onSuccess: () => {
      setError("");
      setCopied("email");
      if (person) qc.invalidateQueries({ queryKey: ["admin", "invites"] });
    },
    onError: (e) => setError(e instanceof DOMException ? "The browser didn't allow copying. Click the page and try again." : authMessage(e)),
  });

  const stop = async (id: string, who: string) => {
    const ok = await confirm({
      title: `Never write to @${who} again?`,
      body: "For someone who replied “stop”. The console won't write another email for them.",
      confirm: "Unsubscribe them",
    });
    if (!ok) return;
    try {
      await adminApi.stopInvites(id);
      if (person?.login === who) setPerson(null);
      qc.invalidateQueries({ queryKey: ["admin", "invites"] });
    } catch (e) {
      setError(authMessage(e));
    }
  };

  if (list.error) return <FormAlert>{authMessage(list.error)}</FormAlert>;
  if (!list.data) return <Skeleton className="h-[36rem] w-full" />;
  const { versions, written, admins_only } = list.data;

  return (
    <div className="space-y-6">
      {confirmDialog}
      {admins_only && (
        <FormAlert tone="info">
          This copy is for admins only. Look people up and copy the examples to yourself; write to people from the live one.
        </FormAlert>
      )}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <Panel>
          <PanelHeader
            title="Who"
            description="Someone you know, or who asked about GitPulse. GitHub doesn't allow its data in emails to strangers."
          />
          <form
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              find.mutate();
            }}
            className="grid items-end gap-3 px-6 pb-5 sm:grid-cols-[1fr_auto]"
          >
            <Field label="GitHub username" htmlFor="invite-login">
              <Input
                id="invite-login"
                value={login}
                onChange={(e) => setLogin(e.target.value)}
                maxLength={100}
                required
                autoComplete="off"
                spellCheck={false}
                placeholder="octocat"
              />
            </Field>
            <Button type="submit" variant="secondary" loading={find.isPending}>
              Look up
            </Button>
          </form>
          {person && (
            <div className="space-y-4 border-t border-hairline px-6 py-4">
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
              <Field label="First name" htmlFor="invite-name">
                <Input id="invite-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="off" />
              </Field>
              {person.written_at && (
                <p className="text-[12.5px] text-warning">You already wrote to them {relativeTime(person.written_at)}.</p>
              )}
            </div>
          )}

          <fieldset className="border-t border-hairline px-6 py-4">
            <legend className="sr-only">Version</legend>
            <p className="pb-3 text-[12.5px] text-ink-3">
              {person ? `What fits @${person.login}, best first.` : "Examples with a made-up person. Look someone up to write theirs."}
            </p>
            <div className="space-y-1.5">
              {(person ? person.fits.map((id) => versions.find((v) => v.id === id)!) : versions).map((v, i) => (
                <label
                  key={v.id}
                  className={cn(
                    "flex cursor-pointer items-center gap-3 rounded-control border px-3 py-2 transition-colors",
                    "has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-indigo-lift",
                    v.id === version ? "border-indigo-2/50 bg-indigo-2/12" : "border-hairline hover:bg-glass-hover",
                  )}
                >
                  <input
                    type="radio"
                    name="invite-version"
                    checked={v.id === version}
                    onChange={() => {
                      setVersion(v.id);
                      setCopied(null);
                    }}
                    className="size-3.5 shrink-0 accent-indigo-2 outline-none"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium text-ink">{v.name}</span>
                    <span className="block text-[12.5px] text-ink-3">{v.about}</span>
                  </span>
                  {person && i === 0 && <Badge tone="brand">best fit</Badge>}
                </label>
              ))}
            </div>
          </fieldset>

          <div className="space-y-3 border-t border-hairline px-6 py-4">
            <FormAlert>{error}</FormAlert>
            <div className="flex flex-wrap items-center justify-end gap-2">
              <Button variant="secondary" size="sm" className="gap-1.5" onClick={copySubject} disabled={!preview.data}>
                {copied === "subject" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />} Copy subject
              </Button>
              <Button
                variant="primary"
                size="sm"
                className="gap-1.5"
                onClick={() => copyEmail.mutate()}
                loading={copyEmail.isPending}
                disabled={!preview.data || (admins_only && !!person)}
              >
                {!copyEmail.isPending && (copied === "email" ? <Check className="size-3.5" /> : <Copy className="size-3.5" />)}
                {person ? "Copy email" : "Copy example"}
              </Button>
            </div>
            <p role="status" className="text-right text-[12.5px] text-ink-3">
              {copied === "email"
                ? person
                  ? "Copied. Paste it into Gmail and send it yourself."
                  : "Example copied. Its numbers are made up: send it only to yourself."
                : copied === "subject"
                  ? "Subject copied."
                  : "GitPulse doesn't send these. You paste them into your own Gmail."}
            </p>
          </div>
        </Panel>
        <EmailPreview
          title={person ? `As ${name || person.login} will see it` : "With a made-up person"}
          subject={preview.data?.subject}
          html={preview.data && `<body style="margin:16px;background:#fff">${preview.data.html}</body>`}
          error={preview.error}
        />
      </div>

      <Panel>
        <PanelHeader title="Written to" description="Everyone you copied an invite for. Anyone who unsubscribes can't be written to again." />
        {!written.total ? (
          <Empty compact art="people" title="No invites yet">
            People appear here once you copy an invite for them.
          </Empty>
        ) : (
          <>
            <ul className="divide-y divide-hairline border-t border-hairline">
              {written.items.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-6 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-[13.5px] text-ink">{r.login ? `@${r.login}` : "Deleted account"}</p>
                    <p className="text-[12.5px] break-words text-ink-3">
                      {r.version} · {formatDateTime(r.at)} · by {r.by}
                    </p>
                  </div>
                  {r.unsubscribed ? (
                    <Badge tone="neutral">unsubscribed</Badge>
                  ) : (
                    <Button variant="ghost" size="sm" aria-label={`Unsubscribe @${r.login}`} onClick={() => stop(r.id, r.login)}>
                      Unsubscribe
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            <Pagination page={page} perPage={10} total={written.total} onPage={setPage} label="Invites" />
          </>
        )}
      </Panel>
    </div>
  );
}
