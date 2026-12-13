"use client";

import { useMemo, useRef, useState } from "react";
import { CheckCircle2, Clock3, ExternalLink, Inbox, Loader2, Mail, MessageSquareReply } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { SupportTicket } from "@/db/support";

// Treat the stored mailbox as data, never as mailto query parameters or recipients.
function mailboxHref(email: string): string | null {
  const at = email.indexOf("@");
  // Legacy rows may predate the current submission checks. Keep invalid
  // addresses visible as text, but never hand them to an external mail client.
  if (email.length > 254 || at < 1 || at !== email.lastIndexOf("@") ||
      /[\s,;<>()[\]:"\\\u0000-\u001f\u007f-\u009f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/u.test(email)) return null;
  const local = email.slice(0, at);
  const labels = email.slice(at + 1).split(".");
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") ||
      local.includes("..") || labels.length < 2 ||
      !labels.every((label) => label.length <= 63 &&
        /^[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u.test(label))) return null;
  try {
    return "mailto:" + encodeURIComponent(email.slice(0, at)) + "@" + encodeURIComponent(email.slice(at + 1));
  } catch {
    // Malformed legacy Unicode must not break the entire staff inbox.
    return null;
  }
}

function CustomerEmail({ email }: { email: string }) {
  const href = mailboxHref(email);
  const style = "mt-1 flex items-center gap-1 break-all text-xs text-slate-500";
  return href
    ? <a href={href} className={style + " hover:text-blue-700"}><Mail className="size-3" />{email}</a>
    : <span className={style}>{email}</span>;
}

// Legacy tickets can contain sensitive query strings. Never navigate with them.
function SourcePageLink({ pageUrl }: { pageUrl: string }) {
  if (!/^\/(?!\/)/.test(pageUrl) || /[\\\u0000-\u001f\u007f]/.test(pageUrl)) return null;
  const origin = "https://recomvia.invalid";
  let pathname: string;
  try {
    const url = new URL(pageUrl, origin);
    if (url.origin !== origin || url.pathname.startsWith("//")) return null;
    pathname = url.pathname;
    // Same-origin is not enough: a submitted URL must not send staff to auth,
    // API, sign-out or other action routes. Link only known display pages.
    const displayPath = pathname.replace(/\/$/, "") || "/";
    if (!/^(?:\/|\/ar|(?:\/ar)?\/(?:blog(?:\/[a-z0-9-]+)?|contact|faq|methodology|pricing|privacy|terms|billing-policy)|\/(?:dashboard|report|fix-center|subscriptions))$/.test(displayPath)) return null;
  } catch {
    return null;
  }
  return <a href={pathname} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs font-bold text-blue-700">Source page <ExternalLink className="size-3" /></a>;
}

function formatDate(value: string) {
  try {
    const normalized = /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value.replace(" ", "T")}Z`;
    return new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" }).format(new Date(normalized));
  } catch {
    return value;
  }
}

// Match the reply endpoint's trimmed character, control-code and upload limits.
function validateReply(reply: string): string | null {
  const value = reply.trim();
  if (value.length < 5 || value.length > 4000) return "Reply must be between 5 and 4,000 characters.";
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(reply)) {
    return "Remove invisible control or direction characters from the reply.";
  }
  // JSON can carry escaped lone surrogates even when its UTF-8 bytes are valid.
  if (/[\ud800-\udfff]/u.test(reply)) {
    return "Remove malformed characters from the reply.";
  }
  if (new TextEncoder().encode(JSON.stringify({ reply: value })).byteLength > 16_384) {
    return "Reply is too large to send. Please shorten it.";
  }
  return null;
}

// Keep local state in the same order as the server's bounded queue after a reply.
function compareInboxTickets(a: SupportTicket, b: SupportTicket) {
  const aOpen = a.status === "open";
  const bOpen = b.status === "open";
  if (aOpen !== bOpen) return aOpen ? -1 : 1;
  const chronological = a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id - b.id;
  return aOpen ? chronological : -chronological;
}

const uncertainReplyMessage = "Reply could not be confirmed. Your draft has been retained. It may already have been saved; verify the ticket in another tab before retrying.";

// Use only controlled messages: a proxy or transport error may contain private diagnostics.
function replyFailureMessage(status: number): string {
  // A proxy timeout may arrive after the reply was saved, even with HTTP 408.
  if (status === 408 || status >= 500) return uncertainReplyMessage;
  switch (status) {
    case 400: return "Check the reply and try again. Your draft has been retained.";
    case 403:
    case 404: return "The ticket or staff access could not be verified. Your draft has been retained.";
    case 413: return "Reply is too large to send. Please shorten it.";
    default: return "Reply could not be saved. Your draft has been retained.";
  }
}

export function SupportInbox({ initialTickets }: { initialTickets: SupportTicket[] }) {
  const [tickets, setTickets] = useState(initialTickets);
  const [filter, setFilter] = useState<"open" | "answered" | "all">("open");
  const [selected, setSelected] = useState<SupportTicket | null>(null);
  const [reply, setReply] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const replyInFlight = useRef(false);
  const activeReply = useRef<SupportTicket | null>(null);
  const currentDraft = useRef("");
  // Keep only edited drafts for loaded tickets, in memory for this page lifetime.
  const retainedDrafts = useRef(new Map<SupportTicket["id"], string>());
  const visible = useMemo(() => tickets.filter((ticket) => filter === "all" || ticket.status === filter), [filter, tickets]);
  const openCount = tickets.filter((ticket) => ticket.status === "open").length;
  const replyValidation = validateReply(reply);
  const showReplyValidation = Boolean(reply && replyValidation);

  function startReply(ticket: SupportTicket) {
    if (replyInFlight.current || activeReply.current) return;
    // Each opening gets its own identity, even when reopening the same ticket.
    const session = { ...ticket };
    activeReply.current = session;
    currentDraft.current = retainedDrafts.current.get(ticket.id) ?? (ticket.humanReply || "");
    setSelected(session);
    setReply(currentDraft.current);
    setError("");
  }

  function dismissReply(discard = false) {
    if (!selected || activeReply.current !== selected || replyInFlight.current) return;
    if (discard || currentDraft.current === (selected.humanReply || "")) {
      retainedDrafts.current.delete(selected.id);
    } else {
      retainedDrafts.current.set(selected.id, currentDraft.current);
    }
    activeReply.current = null;
    currentDraft.current = "";
    setSelected(null);
    setReply("");
  }

  async function saveReply() {
    if (!selected || activeReply.current !== selected || replyInFlight.current || reply !== currentDraft.current || replyValidation) return;
    replyInFlight.current = true;
    setSaving(true);
    setError("");
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Bound both headers and body, even when an adapter ignores abort.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error("Staff reply deadline"));
      }, 10_000);
    });
    try {
      const response = await Promise.race([fetch(`/api/support/tickets/${selected.id}/reply`, {
        method: "POST",
        redirect: "error",
        referrerPolicy: "origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ reply: reply.trim() }),
        signal: controller.signal,
      }), deadline]);
      if (!response.ok) {
        setError(replyFailureMessage(response.status));
        return;
      }
      const data: unknown = await Promise.race([response.json(), deadline]);
      const confirmation = data && typeof data === "object" && !Array.isArray(data)
        ? data as Record<string, unknown> : null;
      // A generic 2xx response is not evidence that the reply was persisted.
      if (response.status !== 200 || confirmation?.ok !== true || confirmation.status !== "answered" ||
          confirmation.ticketId !== selected.id) {
        setError(uncertainReplyMessage);
        return;
      }
      const updated: SupportTicket = { ...selected, humanReply: reply.trim(), status: "answered", answeredAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
      setTickets((current) => current.map((ticket) => ticket.id === selected.id ? updated : ticket).sort(compareInboxTickets));
      retainedDrafts.current.delete(selected.id);
      activeReply.current = null;
      currentDraft.current = "";
      setSelected(null);
      setReply("");
    } catch {
      setError(timedOut
        ? "Reply confirmation timed out. Your draft has been retained. It may already have been saved; verify the ticket in another tab before retrying."
        : uncertainReplyMessage);
    } finally {
      clearTimeout(timer);
      replyInFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5"><div className="flex items-center gap-2 text-sm font-bold text-amber-700"><Clock3 className="size-4" />Awaiting reply</div><p className="mt-3 text-3xl font-extrabold text-slate-900">{openCount}</p></div>
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50 p-5"><div className="flex items-center gap-2 text-sm font-bold text-emerald-700"><CheckCircle2 className="size-4" />Answered</div><p className="mt-3 text-3xl font-extrabold text-slate-900">{tickets.length - openCount}</p></div>
        <div className="rounded-2xl border border-blue-200 bg-blue-50 p-5"><div className="flex items-center gap-2 text-sm font-bold text-blue-700"><Inbox className="size-4" />Total loaded</div><p className="mt-3 text-3xl font-extrabold text-slate-900">{tickets.length}</p></div>
      </div>

      <div className="mt-6 overflow-hidden rounded-[24px] border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-col gap-4 border-b border-slate-200 p-5 sm:flex-row sm:items-center sm:justify-between">
          <div><h2 className="font-extrabold">Customer questions</h2><p role="status" className="mt-1 text-xs text-slate-500">Showing {visible.length} of {tickets.length} loaded tickets</p><p className="mt-1 text-xs text-slate-500">Up to 100 tickets, oldest open first · times shown in UTC</p></div>
          <div role="group" aria-label="Filter support tickets" className="flex rounded-xl bg-slate-100 p-1">{(["open", "answered", "all"] as const).map((item) => <Button key={item} type="button" variant="ghost" aria-pressed={filter === item} onClick={() => setFilter(item)} className={`h-9 rounded-lg px-4 text-xs font-bold capitalize ${filter === item ? "bg-white text-blue-700 shadow-sm" : "text-slate-500"}`}>{item}</Button>)}</div>
        </div>

        {tickets.length >= 100 && <p className="border-b border-slate-200 px-5 py-3 text-sm text-slate-600">This is a limited batch, not a total. Save any drafts before reloading to check for more tickets.</p>}
        {visible.length ? (
          <Table>
            <TableHeader><TableRow className="bg-slate-50"><TableHead className="px-5">Ticket</TableHead><TableHead>Customer</TableHead><TableHead className="min-w-[320px]">Question</TableHead><TableHead>Status</TableHead><TableHead className="pr-5 text-right">Action</TableHead></TableRow></TableHeader>
            <TableBody>{visible.map((ticket) => <TableRow key={ticket.id}>
              <TableCell className="px-5 align-top"><p className="font-mono text-xs font-bold text-blue-700">{ticket.publicId}</p><p className="mt-1 text-xs text-slate-400">{formatDate(ticket.createdAt)}</p></TableCell>
              <TableCell className="align-top"><p className="font-bold text-slate-900">{ticket.requesterName}</p><CustomerEmail email={ticket.requesterEmail} /></TableCell>
              <TableCell className="max-w-[480px] whitespace-normal align-top"><p dir="auto" className="line-clamp-3 [overflow-wrap:anywhere] text-sm leading-6 text-slate-700">{ticket.question}</p><SourcePageLink pageUrl={ticket.pageUrl} /></TableCell>
              <TableCell className="align-top"><Badge variant="outline" className={ticket.status === "answered" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : "border-amber-200 bg-amber-50 text-amber-700"}>{ticket.status}</Badge></TableCell>
              <TableCell className="pr-5 text-right align-top"><Button type="button" variant={ticket.status === "open" ? "default" : "outline"} onClick={() => startReply(ticket)} disabled={saving} className={`rounded-xl font-bold ${ticket.status === "open" ? "bg-blue-600" : ""}`}><MessageSquareReply className="size-4" />{ticket.status === "open" ? "Reply" : "Edit reply"}</Button></TableCell>
            </TableRow>)}</TableBody>
          </Table>
        ) : <div className="py-20 text-center"><Inbox className="mx-auto size-8 text-slate-300" /><p className="mt-4 font-extrabold text-slate-900">{`No ${filter === "all" ? "" : filter + " "}tickets${tickets.length >= 100 ? " in the loaded batch" : ""}`}</p><p className="mt-1 text-sm text-slate-500">{tickets.length >= 100 ? "More tickets may be available after reloading." : "New assistant escalations will appear here."}</p></div>}
      </div>

      <Dialog open={Boolean(selected)} onOpenChange={(value) => { if (!value) dismissReply(); }}>
        <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
          <DialogHeader><DialogTitle>Reply to {selected?.publicId}</DialogTitle><DialogDescription>The visitor can retrieve this reply securely from the Recomvia Assistant using the ticket credentials stored in their browser.</DialogDescription></DialogHeader>
          {selected && <div className="min-w-0 rounded-xl border border-slate-200 bg-slate-50 p-4"><p className="text-xs font-bold uppercase tracking-[.12em] text-slate-400">Customer question</p><p dir="auto" className="mt-2 whitespace-pre-wrap [overflow-wrap:anywhere] text-sm leading-6 text-slate-700">{selected.question}</p></div>}
          <Textarea dir="auto" aria-label="Human reply" value={reply} disabled={saving} aria-invalid={showReplyValidation} aria-describedby={showReplyValidation ? "staff-reply-validation" : undefined} onChange={(event) => {
            if (!selected || activeReply.current !== selected || replyInFlight.current) return;
            currentDraft.current = event.target.value;
            setReply(event.target.value);
          }} minLength={5} maxLength={4000} placeholder="Write a clear, complete human reply…" className="min-h-44 rounded-xl" />
          {showReplyValidation && <p id="staff-reply-validation" className="text-sm font-semibold text-red-700">{replyValidation}</p>}
          {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700">{error}</p>}
          <p className="text-xs text-slate-500">Closing this dialog keeps unsaved edits until you reload or leave this page. Cancel discards them.</p>
          <DialogFooter><Button type="button" variant="outline" onClick={() => dismissReply(true)} disabled={saving} className="rounded-xl">Cancel</Button><Button type="button" onClick={() => void saveReply()} disabled={saving || Boolean(replyValidation)} className="rounded-xl bg-blue-600 font-bold">{saving ? <><Loader2 className="size-4 animate-spin" />Saving…</> : "Publish human reply"}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
