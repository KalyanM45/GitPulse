"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FlaskConical, Pencil, Send } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Invites } from "@/components/admin/email-invites";
import { EmailPreview } from "@/components/admin/email-preview";
import { Avatar } from "@/components/admin/member-bits";
import { Field, FormAlert } from "@/components/auth/auth-ui";
import { Button } from "@/components/ui/button";
import { Panel, PanelHeader } from "@/components/ui/card";
import { useConfirm } from "@/components/ui/confirm";
import { Pagination, usePaged } from "@/components/ui/data-table";
import { Empty } from "@/components/ui/empty";
import { Dropdown, DropdownContent, DropdownItem, DropdownTrigger, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/overlays";
import { Badge, Input, SearchInput, Skeleton } from "@/components/ui/primitives";
import {
  adminApi,
  authMessage,
  type EmailDraft,
  type EmailPerson,
  type EmailsPage,
  type EmailTemplate,
} from "@/lib/auth";
import { formatDateTime, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type Group = EmailTemplate["group"];

const GROUPS: { id: Group; label: string; about: string; none: string }[] = [
  { id: "connect", label: "Not connected", about: "Signed up, but never connected GitHub.", none: "Everyone has connected GitHub" },
  { id: "reconnect", label: "Reconnect", about: "GitHub stopped working for them, or they disconnected.", none: "Every connection works" },
  { id: "first_sync", label: "First sync", about: "Connected, but the first sync hasn't finished.", none: "Every first sync finished" },
  { id: "issue", label: "Had a problem", about: "Ran into an error in the past 30 days.", none: "Nobody ran into a problem" },
  { id: "quiet", label: "Quiet", about: "Set up, but not seen for two weeks.", none: "Nobody has gone quiet" },
  { id: "active", label: "Active", about: "Set up and here in the past two weeks.", none: "Nobody active yet" },
  { id: "all", label: "Everyone", about: "Everyone with an account.", none: "No members yet" },
];

const inGroup = (p: EmailPerson, g: Group) => (g === "all" ? true : g === "issue" ? !!p.problem : p.stage === g);

const toDraft = (t: EmailTemplate): EmailDraft => ({
  template: t.id,
  subject: t.subject,
  heading: t.heading,
  message: t.message,
  button: t.button,
  link: t.link,
});

export default function EmailsAdminPage() {
  return (
    <Tabs defaultValue="members">
      <TabsList className="mb-6">
        <TabsTrigger value="members" panel>
          Members
        </TabsTrigger>
        <TabsTrigger value="invites" panel>
          Invites
        </TabsTrigger>
        <TabsTrigger value="sent" panel>
          Sent
        </TabsTrigger>
      </TabsList>
      {/* Members stays in place behind the other tabs, so a half-written message isn't lost. */}
      <TabsContent value="members" forceMount className="outline-none data-[state=inactive]:hidden">
        <Suspense fallback={<Skeleton className="h-[36rem] w-full" />}>
          <Members />
        </Suspense>
      </TabsContent>
      <TabsContent value="invites" className="outline-none">
        <Invites />
      </TabsContent>
      <TabsContent value="sent" className="outline-none">
        <Sent />
      </TabsContent>
    </Tabs>
  );
}

function Members() {
  const { data, isLoading, error } = useQuery({ queryKey: ["admin", "emails"], queryFn: adminApi.emails });
  if (error) return <FormAlert>{authMessage(error)}</FormAlert>;
  if (isLoading || !data) return <Skeleton className="h-[36rem] w-full" />;
  return <Composer data={data} />;
}

function Composer({ data }: { data: EmailsPage }) {
  const qc = useQueryClient();
  const to = useSearchParams().get("to");
  const asked = data.people.find((p) => p.email === to);

  const suggest = (g: Group) => data.templates.find((t) => t.group === g) ?? data.templates[data.templates.length - 1];
  // Open on the person asked for, or the first group with someone in it.
  const [group, setGroup] = useState<Group>(
    () => asked?.stage ?? GROUPS.find((g) => data.people.some((p) => inGroup(p, g.id)))?.id ?? "connect",
  );
  const [picked, setPicked] = useState<string[]>(asked && !asked.opted_out ? [asked.email] : []);
  const [draft, setDraft] = useState<EmailDraft>(() => toDraft(suggest(group)));
  // The preview already shows the words, so the form opens only to change them.
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [confirm, confirmDialog] = useConfirm();

  const template = data.templates.find((t) => t.id === draft.template)!;
  const edited = JSON.stringify(toDraft(template)) !== JSON.stringify(draft);

  // One id per send: the same while it's retried, a new one once anything changes.
  const sendId = useRef("");
  useEffect(() => {
    sendId.current = crypto.randomUUID();
  }, [draft, picked]);

  const choose = (g: Group) => {
    setGroup(g);
    setPicked([]);
    setNotice("");
    if (!edited) setDraft(toDraft(suggest(g))); // never throw away what was written
  };

  const first = data.people.find((p) => p.email === picked[0]);
  const send = useMutation({
    mutationFn: () => adminApi.sendEmail(sendId.current, draft, picked),
    onSuccess: (r) => {
      setError("");
      setNotice(
        `Sent to ${r.sent} ${r.sent === 1 ? "person" : "people"}.` +
          (r.skipped.length ? ` Not sent: ${r.skipped.map((s) => `${s.email} (${s.why.toLowerCase()})`).join(", ")}.` : ""),
      );
      setPicked([]);
      qc.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (e) => setError(authMessage(e)),
  });
  const test = useMutation({
    mutationFn: () => adminApi.testEmail(draft),
    onSuccess: (r) => {
      setError("");
      setNotice(`Test sent to ${r.to}.`);
    },
    onError: (e) => setError(authMessage(e)),
  });

  const press = async () => {
    setNotice("");
    const names = picked.slice(0, 3).join(", ") + (picked.length > 3 ? ` and ${picked.length - 3} more` : "");
    const ok = await confirm({
      title: `Send to ${picked.length} ${picked.length === 1 ? "person" : "people"}?`,
      body: `“${draft.subject}” goes to ${names}. It can't be taken back.`,
      confirm: "Send",
    });
    if (ok) send.mutate();
  };

  return (
    <>
      {confirmDialog}
      {!data.ready && (
        <FormAlert tone="info">
          Sending isn&apos;t set up yet. You can choose people, write and preview; Send works once the Resend key,
          the sender address and the reply address are added to the server&apos;s settings.
        </FormAlert>
      )}
      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <div className="min-w-0 space-y-6">
          <People data={data} group={group} onGroup={choose} picked={picked} onPick={setPicked} />
          <Panel>
            <PanelHeader
              title="Message"
              description={template.about}
              action={
                <Dropdown>
                  <DropdownTrigger asChild>
                    <Button variant="secondary" size="sm" className="gap-1.5">
                      {template.name} <ChevronDown className="size-3.5 text-ink-3" />
                    </Button>
                  </DropdownTrigger>
                  <DropdownContent>
                    {data.templates.map((t) => (
                      <DropdownItem key={t.id} selected={t.id === template.id} onSelect={() => setDraft(toDraft(t))}>
                        {t.name}
                      </DropdownItem>
                    ))}
                  </DropdownContent>
                </Dropdown>
              }
            />
            {(editing || draft.template === "blank") && <Editor draft={draft} onChange={setDraft} />}
            <div className="space-y-4 border-t border-hairline px-6 py-4">
              <FormAlert>{error}</FormAlert>
              {notice && <FormAlert tone="info">{notice}</FormAlert>}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <div className="mr-auto flex gap-2">
                  {draft.template !== "blank" && (
                    <Button variant="ghost" size="sm" className="gap-1.5" aria-expanded={editing} onClick={() => setEditing(!editing)}>
                      <Pencil className="size-3.5" /> {editing ? "Close editor" : "Edit message"}
                    </Button>
                  )}
                  {edited && (
                    <Button variant="ghost" size="sm" onClick={() => setDraft(toDraft(template))}>
                      Undo my changes
                    </Button>
                  )}
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  className="gap-1.5"
                  onClick={() => test.mutate()}
                  loading={test.isPending}
                  disabled={!data.ready}
                >
                  {!test.isPending && <FlaskConical className="size-3.5" />} Send me a test
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  className="gap-1.5"
                  onClick={press}
                  loading={send.isPending}
                  disabled={!data.ready || !picked.length || picked.length > data.max_per_send || !draft.subject.trim()}
                >
                  {!send.isPending && <Send className="size-3.5" />}
                  {picked.length ? `Send to ${picked.length}` : "Send"}
                </Button>
              </div>
              {picked.length > data.max_per_send && (
                <p className="text-right text-[12.5px] text-warning">At most {data.max_per_send} people at a time.</p>
              )}
            </div>
          </Panel>
        </div>
        <Preview draft={draft} person={first} from={data.from} replyTo={data.reply_to} />
      </div>
    </>
  );
}

function People({
  data,
  group,
  onGroup,
  picked,
  onPick,
}: {
  data: EmailsPage;
  group: Group;
  onGroup: (g: Group) => void;
  picked: string[];
  onPick: (emails: string[]) => void;
}) {
  const [query, setQuery] = useState("");
  const current = GROUPS.find((g) => g.id === group)!;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.people.filter(
      (p) =>
        inGroup(p, group) &&
        (!q || p.email.includes(q) || p.name.toLowerCase().includes(q) || (p.github_login ?? "").toLowerCase().includes(q)),
    );
  }, [data, group, query]);
  const { shown, pager } = usePaged(rows, 6, `${group}|${query}`, { label: "People" });
  const open = rows.filter((p) => !p.opted_out).map((p) => p.email);
  const all = open.length > 0 && open.every((e) => picked.includes(e));

  return (
    <Panel>
      <PanelHeader
        title="Who"
        description={current.about}
        action={<SearchInput value={query} onChange={setQuery} placeholder="Search people" />}
      />
      <div role="group" aria-label="Where they are" className="flex flex-wrap gap-1.5 px-6 pb-4">
        {GROUPS.map((g) => {
          const n = data.people.filter((p) => inGroup(p, g.id)).length;
          if (!n && g.id !== group) return null; // groups with nobody in them are only noise
          return (
            <button
              key={g.id}
              type="button"
              aria-pressed={g.id === group}
              onClick={() => onGroup(g.id)}
              className={cn(
                "inline-flex h-8 items-center gap-1.5 rounded-control border px-2.5 text-[12.5px] font-medium transition-colors",
                "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift",
                g.id === group
                  ? "border-indigo-2/50 bg-indigo-2/12 text-ink"
                  : "border-hairline text-ink-2 hover:bg-glass-hover hover:text-ink",
              )}
            >
              {g.label}
              <span className={cn("tabular-nums", g.id === group ? "text-indigo-lift" : "text-ink-3")}>{n}</span>
            </button>
          );
        })}
      </div>
      {!rows.length ? (
        <Empty
          compact
          art={query ? "search" : group === "issue" || group === "reconnect" || group === "first_sync" ? "clear" : "people"}
          title={query ? `No results for “${query}”` : current.none}
        />
      ) : (
        <div className="border-t border-hairline">
          <label className="flex cursor-pointer items-center gap-3 px-6 py-2.5 text-[12.5px] text-ink-2">
            <Check
              checked={all}
              onChange={() => onPick(all ? picked.filter((e) => !open.includes(e)) : [...new Set([...picked, ...open])])}
              disabled={!open.length}
            />
            {all ? "Clear" : `Select all ${open.length}`}
            <span className="ml-auto text-ink-3">{picked.length} selected</span>
          </label>
          <ul className="divide-y divide-hairline border-t border-hairline">
            {shown.map((p) => (
              <li key={p.email}>
                <label
                  className={cn(
                    "flex items-center gap-3 px-6 py-3",
                    p.opted_out ? "cursor-not-allowed" : "cursor-pointer hover:bg-glass-hover",
                  )}
                >
                  <Check
                    checked={picked.includes(p.email)}
                    disabled={p.opted_out}
                    onChange={() =>
                      onPick(picked.includes(p.email) ? picked.filter((e) => e !== p.email) : [...picked, p.email])
                    }
                  />
                  <Avatar m={p} />
                  <span className="min-w-0 flex-1">
                    <span className="flex flex-wrap items-center gap-x-2">
                      <span className="truncate text-[13.5px] font-medium text-ink">{p.name || p.email}</span>
                      {p.name && <span className="truncate text-[12.5px] text-ink-3">{p.email}</span>}
                      {p.admin && <Badge tone="brand">admin</Badge>}
                      {p.opted_out && <Badge tone="neutral">stopped emails</Badge>}
                    </span>
                    <span className="block text-[12.5px] break-words text-ink-3">
                      {group === "issue" && p.problem
                        ? `${p.problem.what || "Something went wrong"} · ${relativeTime(p.problem.at)}`
                        : `Joined ${relativeTime(p.joined_at)} · last seen ${relativeTime(p.last_seen_at)}`}
                    </span>
                    {p.last_email && (
                      <span className="block text-[12.5px] break-words text-ink-3">
                        Last emailed {relativeTime(p.last_email.at)}: {p.last_email.subject}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {pager}
        </div>
      )}
    </Panel>
  );
}

function Check(props: { checked: boolean; onChange: () => void; disabled?: boolean }) {
  return (
    <input
      type="checkbox"
      {...props}
      className="size-4 shrink-0 accent-indigo-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-lift disabled:opacity-40"
    />
  );
}

function Editor({ draft, onChange }: { draft: EmailDraft; onChange: (d: EmailDraft) => void }) {
  const set = (key: keyof EmailDraft) => (e: { target: { value: string } }) => onChange({ ...draft, [key]: e.target.value });
  return (
    <div className="space-y-4 px-6 pb-6">
      <Field label="Subject" htmlFor="email-subject">
        <Input id="email-subject" value={draft.subject} onChange={set("subject")} maxLength={150} />
      </Field>
      <Field label="Heading" htmlFor="email-heading">
        <Input id="email-heading" value={draft.heading} onChange={set("heading")} maxLength={120} placeholder="Optional" />
      </Field>
      <Field label="Message" htmlFor="email-message">
        <textarea
          id="email-message"
          aria-describedby="email-message-hint"
          value={draft.message}
          onChange={set("message")}
          maxLength={5000}
          rows={9}
          className="block w-full resize-y rounded-control border border-hairline-strong bg-base px-3 py-2.5 text-[13.5px] leading-relaxed text-ink outline-none placeholder:text-ink-3 focus:border-indigo-2"
        />
      </Field>
      <p id="email-message-hint" className="-mt-2 text-[12.5px] text-ink-3">
        {"{name}"} becomes their first name. Leave an empty line between paragraphs.
      </p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Button" htmlFor="email-button">
          <Input id="email-button" value={draft.button} onChange={set("button")} maxLength={40} placeholder="No button" />
        </Field>
        <Field label="Button opens" htmlFor="email-link">
          <Input id="email-link" value={draft.link} onChange={set("link")} maxLength={500} placeholder="/dashboard or https://…" />
        </Field>
      </div>
    </div>
  );
}

function Preview({
  draft,
  person,
  from,
  replyTo,
}: {
  draft: EmailDraft;
  person?: EmailPerson;
  from: string | null;
  replyTo: string | null;
}) {
  // Follow the typing, but not every key.
  const [settled, setSettled] = useState(draft);
  useEffect(() => {
    const t = setTimeout(() => setSettled(draft), 300);
    return () => clearTimeout(t);
  }, [draft]);
  const name = person?.name ?? "";
  const { data, error } = useQuery({
    queryKey: ["admin", "email-preview", settled, name],
    queryFn: () => adminApi.previewEmail(settled, name),
    placeholderData: (previous) => previous,
    staleTime: Infinity,
  });
  return (
    <EmailPreview title={person ? `As ${person.name || person.email} will see it` : "As they'll see it"} subject={data?.subject} html={data?.html} error={error}>
      <dt className="text-ink-3">From</dt>
      <dd className="break-words text-ink-2">GitPulse {from ? `<${from}>` : "(address not set yet)"}</dd>
      {replyTo && replyTo !== from && (
        <>
          <dt className="text-ink-3">Replies to</dt>
          <dd className="break-words text-ink-2">{replyTo}</dd>
        </>
      )}
    </EmailPreview>
  );
}

function Sent() {
  const [page, setPage] = useState(1);
  const { data } = useQuery({
    queryKey: ["admin", "email-log", page],
    queryFn: () => adminApi.emailLog(page),
    placeholderData: (previous) => previous,
  });
  return (
    <Panel>
      <PanelHeader title="Sent" description="Every email sent from here, newest first." />
      {!data ? (
        <div className="px-6 pb-6">
          <Skeleton className="h-24 w-full" />
        </div>
      ) : !data.total ? (
        <Empty compact art="list" title="Nothing sent yet">
          Emails you send appear here, with who got them.
        </Empty>
      ) : (
        <>
          <ul className="divide-y divide-hairline border-t border-hairline">
            {data.items.map((m) => (
              <li key={m.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-6 py-3">
                <div className="min-w-0">
                  <p className="text-[13.5px] break-words text-ink">{m.subject}</p>
                  <p className="text-[12.5px] break-words text-ink-3">
                    To {m.email} · by {m.by}
                    {m.error ? ` · ${m.error}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[12px] text-ink-3">
                  <Badge tone={m.status === "sent" ? "positive" : m.status === "failed" ? "negative" : "neutral"}>{m.status}</Badge>
                  {formatDateTime(m.at)}
                </div>
              </li>
            ))}
          </ul>
          <Pagination page={page} perPage={20} total={data.total} onPage={setPage} label="Sent emails" />
        </>
      )}
    </Panel>
  );
}
