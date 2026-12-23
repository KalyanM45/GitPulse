"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FlaskConical, Send } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Invites } from "@/components/admin/email-invites";
import { EmailMessage, PANE } from "@/components/admin/email-message";
import { SharedEmails } from "@/components/admin/email-shared";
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
  type SentEmail,
  type SentKind,
} from "@/lib/auth";
import { formatDateTime, relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

type Group = EmailTemplate["group"];

const GROUPS: { id: Group; label: string; none: string }[] = [
  { id: "verify", label: "Didn't finish signing up", none: "Everyone finished signing up" },
  { id: "connect", label: "Not connected", none: "Everyone has connected GitHub" },
  { id: "reconnect", label: "Reconnect", none: "Every connection works" },
  { id: "first_sync", label: "First sync", none: "Every first sync finished" },
  { id: "issue", label: "Had a problem", none: "Nobody ran into a problem" },
  { id: "quiet", label: "Quiet", none: "Nobody has gone quiet" },
  { id: "active", label: "Active", none: "Nobody active yet" },
  { id: "all", label: "Everyone", none: "No members yet" },
];

/** Until they've signed up, only the reminder to finish can go to them. */
const inGroup = (p: EmailPerson, g: Group) =>
  p.stage === "verify" || g === "verify" ? p.stage === g : g === "all" ? true : g === "issue" ? !!p.problem : p.stage === g;

const canGet = (p: EmailPerson) => !p.opted_out && !p.undeliverable;

const toDraft = (t: EmailTemplate): EmailDraft => ({
  template: t.id,
  subject: t.subject,
  heading: t.heading,
  message: t.message,
  button: t.button,
  link: t.link,
  html: "",
});

/** What ChatGPT gives back for our prompt, rather than words to put in our design. */
const isDesign = (text: string) => /^\s*(<|```)|<!--\s*subject\s*:/i.test(text);
const pastedSubject = (html: string) => /<!--\s*subject\s*:\s*([\s\S]*?)\s*-->/i.exec(html)?.[1] ?? "";

const TABS = ["members", "invites", "shared", "sent"];

export default function EmailsAdminPage() {
  return (
    <Suspense fallback={<Skeleton className="h-[36rem] w-full" />}>
      <Sections />
    </Suspense>
  );
}

function Sections() {
  const asked = useSearchParams().get("tab") ?? "";
  return (
    <Tabs defaultValue={TABS.includes(asked) ? asked : "members"}>
      <div className="mb-6 max-w-full overflow-x-auto">
        <TabsList>
          <TabsTrigger value="members" panel>
            Members
          </TabsTrigger>
          <TabsTrigger value="invites" panel>
            Invites
          </TabsTrigger>
          <TabsTrigger value="shared" panel>
            Shared pages
          </TabsTrigger>
          <TabsTrigger value="sent" panel>
            Sent
          </TabsTrigger>
        </TabsList>
      </div>
      {/* Members stays in place behind the other tabs, so a half-written message isn't lost. */}
      <TabsContent value="members" forceMount className="outline-none data-[state=inactive]:hidden">
        <Members />
      </TabsContent>
      <TabsContent value="invites" className="outline-none">
        <Invites />
      </TabsContent>
      <TabsContent value="shared" className="outline-none">
        <SharedEmails />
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
  const [picked, setPicked] = useState<string[]>(asked && canGet(asked) ? [asked.email] : []);
  const [draft, setDraft] = useState<EmailDraft>(() => toDraft(suggest(group)));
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
  // Follow the typing, but not every key.
  const [settled, setSettled] = useState(draft);
  useEffect(() => {
    const t = setTimeout(() => setSettled(draft), 300);
    return () => clearTimeout(t);
  }, [draft]);
  const name = first?.name ?? "";
  const preview = useQuery({
    queryKey: ["admin", "email-preview", settled, name],
    queryFn: () => adminApi.previewEmail(settled, name),
    placeholderData: (previous) => previous,
    staleTime: Infinity,
  });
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
      <div className="grid gap-6 xl:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <People data={data} group={group} onGroup={choose} picked={picked} onPick={setPicked} />
        <EmailMessage
          picker={
            <Dropdown>
              <DropdownTrigger asChild>
                <Button variant="secondary" size="sm" className="gap-1.5">
                  {draft.template === "custom" ? "Write your own" : template.name} <ChevronDown className="size-3.5 text-ink-3" />
                </Button>
              </DropdownTrigger>
              <DropdownContent align="start">
                {data.templates
                  .filter((t) => t.id !== "custom") // chosen by pasting a design
                  .map((t) => (
                    <DropdownItem
                      key={t.id}
                      selected={t.id === template.id}
                      onSelect={() => {
                        setDraft(toDraft(t));
                        setEditing(t.id === "blank");
                      }}
                    >
                      {t.name}
                    </DropdownItem>
                  ))}
              </DropdownContent>
            </Dropdown>
          }
          to={first ? `${first.name || first.email}${picked.length > 1 ? ` and ${picked.length - 1} more` : ""}` : "Nobody picked yet"}
          from={data.from}
          subject={preview.data?.subject}
          html={preview.data?.html}
          error={preview.error}
          editor={<Editor draft={draft} onChange={setDraft} />}
          editing={editing}
          onEditing={setEditing}
        >
          <FormAlert>{error}</FormAlert>
          {notice && <FormAlert tone="info">{notice}</FormAlert>}
          {picked.length > data.max_per_send && (
            <p className="text-[12.5px] text-warning">At most {data.max_per_send} people at a time.</p>
          )}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {edited && (
              <Button
                variant="ghost"
                size="sm"
                className="mr-auto"
                onClick={() => setDraft(toDraft(data.templates.find((t) => t.id === (draft.template === "custom" ? "blank" : draft.template))!))}
              >
                Undo my changes
              </Button>
            )}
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
        </EmailMessage>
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
  const { shown, pager } = usePaged(rows, 25, `${group}|${query}`, { label: "People" });
  const count = (g: Group) => data.people.filter((p) => inGroup(p, g)).length;
  const open = rows.filter(canGet).map((p) => p.email);
  const all = open.length > 0 && open.every((e) => picked.includes(e));

  return (
    <Panel className={PANE}>
      <div className="flex shrink-0 flex-wrap items-center gap-2 px-5 py-3.5">
        <Dropdown>
          <DropdownTrigger asChild>
            <Button variant="secondary" size="sm" className="gap-1.5" aria-label={`Show: ${current.label}`}>
              {current.label} <span className="text-indigo-lift tabular-nums">{count(group)}</span>
              <ChevronDown className="size-3.5 text-ink-3" />
            </Button>
          </DropdownTrigger>
          <DropdownContent align="start">
            {GROUPS.map((g) => (
              <DropdownItem key={g.id} selected={g.id === group} onSelect={() => onGroup(g.id)}>
                <span className="flex flex-1 justify-between gap-6">
                  {g.label} <span className="text-ink-3 tabular-nums">{count(g.id)}</span>
                </span>
              </DropdownItem>
            ))}
          </DropdownContent>
        </Dropdown>
        <SearchInput value={query} onChange={setQuery} placeholder="Search people" className="min-w-40 flex-1" />
      </div>
      {!rows.length ? (
        <Empty
          compact
          art={query ? "search" : group === "verify" || group === "issue" || group === "reconnect" || group === "first_sync" ? "clear" : "people"}
          title={query ? `No results for “${query}”` : current.none}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col border-t border-hairline">
          <label className="flex shrink-0 cursor-pointer items-center gap-3 px-5 py-2 text-[12.5px] text-ink-2">
            <Check
              checked={all}
              onChange={() => onPick(all ? picked.filter((e) => !open.includes(e)) : [...new Set([...picked, ...open])])}
              disabled={!open.length}
            />
            {all ? "Clear" : `Select all ${open.length}`}
            <span className="ml-auto text-ink-3">{picked.length} selected</span>
          </label>
          <ul className="max-h-[26rem] min-h-0 flex-1 divide-y divide-hairline overflow-y-auto border-t border-hairline xl:max-h-none">
            {shown.map((p) => (
              <li key={p.email}>
                <label
                  className={cn(
                    "flex items-center gap-3 px-5 py-2",
                    !canGet(p) ? "cursor-not-allowed" : "cursor-pointer hover:bg-glass-hover",
                  )}
                >
                  <Check
                    checked={picked.includes(p.email)}
                    disabled={!canGet(p)}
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
                      {p.undeliverable && <Badge tone="negative">{p.undeliverable.toLowerCase()}</Badge>}
                    </span>
                    <span className="block truncate text-[12.5px] text-ink-3">
                      {group === "issue" && p.problem
                        ? `${p.problem.what || "Something went wrong"} · ${relativeTime(p.problem.at)}`
                        : p.stage === "verify"
                          ? `Started ${relativeTime(p.joined_at)}`
                          : `Joined ${relativeTime(p.joined_at)} · last seen ${relativeTime(p.last_seen_at)}`}
                      {p.last_email && (
                        <span title={p.last_email.subject}> · emailed {relativeTime(p.last_email.at)}</span>
                      )}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>
          {pager && <div className="shrink-0">{pager}</div>}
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
  const design = draft.template === "custom";
  // A pasted design brings its own subject, heading and buttons.
  const write = (text: string) =>
    onChange(
      isDesign(text)
        ? { template: "custom", subject: pastedSubject(text), heading: "", message: "", button: "", link: "", html: text }
        : { ...draft, template: design ? "blank" : draft.template, message: text.slice(0, 5000), html: "" },
    );
  return (
    <div className="flex min-h-full flex-col gap-4">
      {!design && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Subject" htmlFor="email-subject">
            <Input id="email-subject" value={draft.subject} onChange={set("subject")} maxLength={150} />
          </Field>
          <Field label="Heading" htmlFor="email-heading">
            <Input id="email-heading" value={draft.heading} onChange={set("heading")} maxLength={120} placeholder="Optional" />
          </Field>
        </div>
      )}
      <div className="flex min-h-52 flex-1 flex-col gap-1.5">
        <label htmlFor="email-message" className="text-[13px] font-medium text-ink-2">
          Message
        </label>
        <textarea
          id="email-message"
          aria-describedby="email-message-hint"
          value={design ? draft.html : draft.message}
          onChange={(e) => write(e.target.value)}
          maxLength={60000}
          spellCheck={!design}
          className={cn(
            "block min-h-44 w-full flex-1 resize-none rounded-control border border-hairline-strong bg-base px-3 py-2.5 leading-relaxed text-ink outline-none placeholder:text-ink-3 focus:border-indigo-2",
            design ? "font-mono text-[12px]" : "text-[13.5px]",
          )}
        />
        <p id="email-message-hint" className="text-[12.5px] text-ink-3">
          {design
            ? draft.subject
              ? "This is a finished design, with its own subject and buttons. Clear it to write plain text."
              : "Add a first line with the subject: <!-- Subject: your subject -->"
            : "{name} becomes their first name. Leave an empty line between paragraphs."}
        </p>
      </div>
      {!design && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Button" htmlFor="email-button">
            <Input id="email-button" value={draft.button} onChange={set("button")} maxLength={40} placeholder="No button" />
          </Field>
          <Field label="Button opens" htmlFor="email-link">
            <Input id="email-link" value={draft.link} onChange={set("link")} maxLength={500} placeholder="/dashboard or https://…" />
          </Field>
        </div>
      )}
    </div>
  );
}

const KINDS: { id: SentKind | "all"; label: string; none: string }[] = [
  { id: "all", label: "All", none: "Nothing sent yet" },
  { id: "member", label: "Members", none: "No emails to members yet" },
  { id: "invite", label: "Invites", none: "No invites yet" },
  { id: "shared", label: "Shared pages", none: "No emails about shared pages yet" },
];
const KIND_BADGE: Record<SentKind, { label: string; tone: "neutral" | "brand" | "warning" }> = {
  member: { label: "Member", tone: "neutral" },
  invite: { label: "Invite", tone: "brand" },
  shared: { label: "Shared page", tone: "warning" },
};

const DELIVERY: Record<string, { label: string; tone: "positive" | "negative" | "warning"; hint: string }> = {
  delivered: { label: "Delivered", tone: "positive", hint: "Their mail server accepted it. It may still be in spam." },
  opened: { label: "Delivered", tone: "positive", hint: "Their mail server accepted it." },
  clicked: { label: "Delivered", tone: "positive", hint: "Their mail server accepted it." },
  delivery_delayed: { label: "Delayed", tone: "warning", hint: "Their mail server isn't answering. Resend keeps trying for up to 14 hours." },
  bounced: { label: "Bounced", tone: "negative", hint: "Their mail server refused it. Usually the address is wrong." },
  suppressed: { label: "Not sent", tone: "negative", hint: "Resend won't write to this address after an earlier bounce or spam report." },
  complained: { label: "Marked as spam", tone: "negative", hint: "They reported it as spam." },
  failed: { label: "Failed", tone: "negative", hint: "Resend couldn't send it." },
};

/** Everything sent from the console, whoever it was to. */
function Sent() {
  const qc = useQueryClient();
  const [kind, setKind] = useState<SentKind | "all">("all");
  const [page, setPage] = useState(1);
  const [confirm, confirmDialog] = useConfirm();
  const { data, error } = useQuery({
    queryKey: ["admin", "email-log", kind, page],
    queryFn: () => adminApi.emailLog(page, kind),
    placeholderData: (previous) => previous,
  });
  const stop = useMutation({
    mutationFn: (id: string) => adminApi.stopInvites(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin"] }),
  });
  const ask = async (m: SentEmail) => {
    const ok = await confirm({
      title: `Never write to ${m.email} again?`,
      body: "For someone who replied “stop”. The console won't email them again.",
      confirm: "Unsubscribe them",
    });
    if (ok) stop.mutate(m.contact_id!);
  };
  const failed = error ?? stop.error;

  return (
    <Panel>
      {confirmDialog}
      <PanelHeader
        title="Sent"
        description="Every email sent from here, newest first."
        action={
          <div className="max-w-full overflow-x-auto">
            <Tabs
              value={kind}
              onValueChange={(v) => {
                setKind(v as SentKind | "all");
                setPage(1);
              }}
            >
              <TabsList>
                {KINDS.map((k) => (
                  <TabsTrigger key={k.id} value={k.id}>
                    {k.label}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          </div>
        }
      />
      {failed && (
        <div className="px-6 pb-4">
          <FormAlert>{authMessage(failed)}</FormAlert>
        </div>
      )}
      {data && !data.sees_delivery && (
        <div className="px-6 pb-4">
          <FormAlert tone="info">
            Whether emails arrived isn&apos;t shown: the Resend key can only send. Use one with full access.
          </FormAlert>
        </div>
      )}
      {!data ? (
        !error && (
          <div className="px-6 pb-6">
            <Skeleton className="h-24 w-full" />
          </div>
        )
      ) : !data.total ? (
        <Empty compact art="list" title={KINDS.find((k) => k.id === kind)!.none}>
          Emails you send appear here, with who got them.
        </Empty>
      ) : (
        <>
          <ul className="divide-y divide-hairline border-t border-hairline">
            {data.items.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-6 py-3">
                <div className="min-w-0 flex-1 basis-72">
                  <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13.5px] text-ink">
                    <span className="break-all">{m.email}</span>
                    <Badge tone={KIND_BADGE[m.kind].tone}>{KIND_BADGE[m.kind].label}</Badge>
                    {m.status !== "sent" && <Badge tone={m.status === "failed" ? "negative" : "neutral"}>{m.status}</Badge>}
                    {m.status === "sent" && m.delivery && DELIVERY[m.delivery] && (
                      <span title={DELIVERY[m.delivery].hint}>
                        <Badge tone={DELIVERY[m.delivery].tone}>{DELIVERY[m.delivery].label}</Badge>
                      </span>
                    )}
                    {m.unsubscribed && <Badge tone="neutral">unsubscribed</Badge>}
                  </p>
                  <p className="mt-0.5 text-[12.5px] break-words text-ink-3">
                    {[m.subject, m.template !== m.subject && m.template, m.login && `@${m.login}`, `by ${m.by}`, m.error]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <div className="flex items-center gap-3 text-[12px] text-ink-3">
                  {m.contact_id && !m.unsubscribed && (
                    <Button variant="ghost" size="sm" aria-label={`Unsubscribe ${m.email}`} onClick={() => ask(m)}>
                      Unsubscribe
                    </Button>
                  )}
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
