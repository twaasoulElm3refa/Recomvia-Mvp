"use client";

import { pageDisplayLocale, readStoredSiteLocale, SITE_LOCALE_EVENT } from "@/lib/site-locale";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { NavigationLink as Link } from "@/app/components/navigation-link";
import {
  ArrowRight,
  Bot,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Headphones,
  Loader2,
  MessageCircleQuestion,
  Send,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from "@/components/ui/sheet";

type ModelContext = {
  registerTool: (tool: Record<string, unknown>, options?: { signal?: AbortSignal }) => void | Promise<void>;
};

type KnowledgeResult = {
  answered: boolean;
  answer?: string;
  title?: string;
  sourceUrl?: string;
  sourceLabel?: string;
  confidence: number;
  language: "ar" | "en";
  suggestedQuestion?: string;
};

// API responses are runtime data, including when the assistant is used via
// a browser tool. Only render grounded answers with local knowledge sources.
function isKnowledgeResult(value: unknown): value is KnowledgeResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  // The browser tool returns this object directly to its host. Reject extra
  // fields rather than forwarding unexpected diagnostics or private metadata.
  const allowedKeys = ["answered", "answer", "title", "sourceUrl", "sourceLabel", "confidence", "language", "suggestedQuestion"];
  if (Object.keys(data).some(key => !allowedKeys.includes(key))) return false;
  if (typeof data.answered !== "boolean" ||
      (data.language !== "ar" && data.language !== "en") ||
      typeof data.confidence !== "number" || !Number.isFinite(data.confidence) ||
      data.confidence < 0 || data.confidence > 100) return false;
  for (const key of ["answer", "title", "sourceUrl", "sourceLabel", "suggestedQuestion"]) {
    if (data[key] !== undefined && typeof data[key] !== "string") return false;
  }
  if (data.sourceUrl !== undefined) {
    const source = data.sourceUrl as string;
    const prefix = data.language === "ar" ? "/ar" : "";
    if (source !== source.trim() || !source.startsWith(prefix) ||
        !/^\/(?:faq#[a-z0-9-]+|blog\/[a-z0-9-]+(?:#questions)?)$/.test(source.slice(prefix.length))) return false;
  }
  return !data.answered || (typeof data.answer === "string" && !!data.answer.trim() && typeof data.sourceUrl === "string");
}

type StoredTicket = {
  reference: string;
  accessKey: string;
  question: string;
  status: string;
  humanReply?: string | null;
  updatedAt?: string;
};

// D1 returns UTC timestamps in a fixed, lexically sortable format.
// Reject impossible calendar values as well as noncanonical strings.
function isTicketTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const date = new Date(value.replace(" ", "T") + "Z");
  return Number.isFinite(date.getTime()) && date.toISOString() === value.replace(" ", "T") + ".000Z";
}

function hasNewerTicketStatus(candidate: StoredTicket, current: StoredTicket): boolean {
  const timestamp = (ticket: StoredTicket) =>
    isTicketTimestamp(ticket.updatedAt) ? ticket.updatedAt : "";
  const next = timestamp(candidate);
  const previous = timestamp(current);
  // The server only transitions open -> answered; a later open snapshot cannot
  // revoke a verified reply. Keep legacy undated records recoverable.
  if (next && previous && candidate.status !== current.status) {
    return candidate.status === "answered";
  }
  return !!next && (next > previous ||
    (next === previous && candidate.status === "answered" && current.status === "open"));
}

const suggestionsEn = [
  "What does the free score include?",
  "What is the difference between subscriptions and Fix Credits?",
  "Can you guarantee an AI recommendation?",
];

const suggestionsAr = [
  "ماذا يشمل الفحص المجاني؟",
  "ما الفرق بين الاشتراك ونقاط الإصلاح؟",
  "هل تضمنون توصية من الذكاء الاصطناعي؟",
];

const ticketStorageKey = "recomvia-support-ticket";

function isValidKnowledgeQuestion(trimmed: string) {
  // Match the API: preserve valid supplementary characters, reject lone surrogates.
  return trimmed.length >= 2 && trimmed.length <= 600 && !/[\ud800-\udfff]/u.test(trimmed);
}

// Browser storage is not a trusted source of typed data. Ignore damaged or
// obsolete records instead of rendering objects or sending invalid credentials.
function parseStoredTicket(saved: string): StoredTicket | null {
  const value: unknown = JSON.parse(saved);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const ticket = value as Partial<StoredTicket>;
  if (
    typeof ticket.reference !== "string" || !/^RCV-[A-Z0-9]+-[A-F0-9]{6}$/.test(ticket.reference) ||
    typeof ticket.accessKey !== "string" || !/^[a-f0-9]{36}$/.test(ticket.accessKey) ||
    typeof ticket.question !== "string" ||
    (ticket.status !== "open" && ticket.status !== "answered") ||
    (ticket.humanReply != null && typeof ticket.humanReply !== "string") ||
    (ticket.status === "open" && ticket.humanReply != null) ||
    (ticket.status === "answered" && (typeof ticket.humanReply !== "string" || !ticket.humanReply.trim())) ||
    (ticket.updatedAt !== undefined && typeof ticket.updatedAt !== "string")
  ) return null;
  return {
    reference: ticket.reference, accessKey: ticket.accessKey, question: ticket.question,
    status: ticket.status, humanReply: ticket.humanReply, updatedAt: ticket.updatedAt,
  };
}

export function KnowledgeAssistant() {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [lastQuestion, setLastQuestion] = useState("");
  const [result, setResult] = useState<KnowledgeResult | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState("");
  const [showEscalation, setShowEscalation] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [supportQuestion, setSupportQuestion] = useState("");
  const [honeypot, setHoneypot] = useState("");
  const [sending, setSending] = useState(false);
  const [ticket, setTicket] = useState<StoredTicket | null>(null);
  const [checking, setChecking] = useState(false);
  const [ticketError, setTicketError] = useState<"" | "unavailable" | "not-found">("");
  const [ticketStorageFailed, setTicketStorageFailed] = useState(false);
  const [pageArabic, setPageArabic] = useState(false);
  const [questionError, setQuestionError] = useState(false);
  const latestQuestionRequest = useRef(0);
  const manualQuestionInFlight = useRef(false);
  const escalationInFlight = useRef(false);
  const activeEscalationResult = useRef<KnowledgeResult | null>(null);
  const lastSubmittedQuestionRequest = useRef<number | null>(null);
  const activeTicket = useRef<StoredTicket | null>(null);
  const latestTicketStatusRequest = useRef(0);
  const ticketStatusInFlight = useRef(false);

  useEffect(() => {
    const root = document.documentElement;
    // Canonical public URLs determine language, while private workspaces use
    // the visitor's saved preference even when <html lang> remains English.
    const syncLanguage = () => {
      const fallback = root.lang.toLowerCase().startsWith("ar") ? "ar" : "en";
      const preference = readStoredSiteLocale(fallback);
      setPageArabic(pageDisplayLocale(window.location.pathname, preference) === "ar");
    };
    syncLanguage();
    const observer = new MutationObserver(syncLanguage);
    observer.observe(root, { attributes: true, attributeFilter: ["lang"] });
    window.addEventListener(SITE_LOCALE_EVENT, syncLanguage);
    window.addEventListener("storage", syncLanguage);
    return () => {
      observer.disconnect();
      window.removeEventListener(SITE_LOCALE_EVENT, syncLanguage);
      window.removeEventListener("storage", syncLanguage);
    };
  }, []);

  const clearActiveTicket = useCallback(() => {
    if (!activeTicket.current) return;
    ++latestTicketStatusRequest.current;
    ticketStatusInFlight.current = false;
    activeTicket.current = null;
    setChecking(false);
    setTicketError("");
    setTicket(null);
    setTicketStorageFailed(false);
  }, []);

  useEffect(() => {
    const restore = (replaceActive: boolean, respectRemoval = false) => {
      try {
        const saved = window.localStorage.getItem(ticketStorageKey);
        // Explicit removal in another tab must not leave private replies visible.
        // Read current storage, not the event snapshot, in case a new ticket won the race.
        if (saved === null && respectRemoval) {
          clearActiveTicket();
          return;
        }
        if (!saved || (!replaceActive && activeTicket.current)) return;
        const restored = parseStoredTicket(saved);
        if (!restored) return;
        const current = activeTicket.current;
        if (current?.reference === restored.reference && current.accessKey === restored.accessKey &&
            !hasNewerTicketStatus(restored, current)) return;
        // A contact submission may replace a ticket while its status is loading.
        // Invalidate that request before changing the visible ticket or storage.
        ++latestTicketStatusRequest.current;
        ticketStatusInFlight.current = false;
        activeTicket.current = restored;
        setChecking(false);
        setTicketError("");
        setTicket(restored);
        setTicketStorageFailed(false);
      } catch {
        // A blocked or damaged storage record cannot replace the current ticket.
      }
    };
    const onContactTicket = () => restore(true);
    const onStorageTicket = (event: StorageEvent) => {
      // A newly confirmed ticket in another tab supersedes the previous card.
      if (event.key !== ticketStorageKey && event.key !== null) return;
      try {
        if (event.storageArea === window.localStorage) restore(true, true);
      } catch {
        // Storage may be unavailable; keep the active session usable.
      }
    };
    window.addEventListener("recomvia-support-ticket-created", onContactTicket);
    window.addEventListener("storage", onStorageTicket);
    const timer = window.setTimeout(() => restore(false), 0);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("recomvia-support-ticket-created", onContactTicket);
      window.removeEventListener("storage", onStorageTicket);
    };
  }, [clearActiveTicket]);

  const ask = useCallback(async (value: string) => {
    const cleanQuestion = value.trim();
    if (!isValidKnowledgeQuestion(cleanQuestion)) return null;
    // Concurrent tool calls still get their own answers, but only the newest
    // question may update the visible conversation and escalation state.
    const requestId = ++latestQuestionRequest.current;
    activeEscalationResult.current = null;
    setOpen(true);
    setAsking(true);
    setError("");
    setResult(null);
    setShowEscalation(false);
    setLastQuestion(cleanQuestion);
    setSupportQuestion(cleanQuestion);
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arabicQuestion = /[\u0600-\u06ff]/.test(cleanQuestion);
    // Never display arbitrary response text or transport diagnostics.
    let failureMessage = arabicQuestion
      ? "تعذر على المساعد الإجابة الآن، حاول مرة أخرى."
      : "The assistant could not answer right now.";
    try {
      // The deadline covers both headers and body. Race explicitly so a
      // stalled transport cannot keep the UI or a browser tool waiting.
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          failureMessage = arabicQuestion
            ? "انتهت مهلة الإجابة، حاول مرة أخرى."
            : "The assistant timed out. Please try again.";
          reject(new Error("Assistant deadline exceeded"));
          controller.abort();
        }, 10_000);
      });
      const { response, data } = await Promise.race([
        (async () => {
          const response = await fetch("/api/assistant", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // Keep URL parameters out of the Referer without suppressing the POST Origin.
            referrerPolicy: "origin",
            // Do not forward private POST bodies to a redirected destination.
            redirect: "error",
            body: JSON.stringify({ question: cleanQuestion }),
            signal: controller.signal,
          });
          controller.signal.throwIfAborted();
          const data: unknown = await response.json();
          return { response, data };
        })(),
        deadline,
      ]);
      // The knowledge endpoint returns a complete answer only with HTTP 200.
      if (response.status !== 200 || !isKnowledgeResult(data)) throw new Error("Invalid assistant response");
      if (requestId === latestQuestionRequest.current) {
        setResult(data);
        if (!data.answered) {
          activeEscalationResult.current = data;
          setShowEscalation(true);
        }
      }
      return data;
    } catch {
      if (requestId === latestQuestionRequest.current) {
        setError(failureMessage);
      }
      return null;
    } finally {
      clearTimeout(timer);
      if (requestId === latestQuestionRequest.current) setAsking(false);
    }
  }, []);

  useEffect(() => {
    const context = (document as Document & { modelContext?: ModelContext }).modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    // The browser integration is optional. A synchronous host error or a
    // rejected registration must not break the ordinary support interface.
    try {
      const registration = context.registerTool(
        {
          name: "ask_recomvia_knowledge",
          title: "Ask Recomvia knowledge",
          description: "Ask a question using only approved Recomvia FAQ and research content. If the knowledge base has no supported answer, the assistant offers a human support request without inventing one.",
          inputSchema: {
            type: "object",
            properties: { question: { type: "string", minLength: 2, maxLength: 600 } },
            required: ["question"],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false, untrustedContentHint: false },
          execute: async (input: unknown) => {
            // Hosts may retain callbacks after cleanup or failed registration.
            if (lifecycle.signal.aborted) throw new Error("Knowledge assistant tool is no longer active.");
            // Hosts can invoke callbacks directly without enforcing inputSchema.
            // Match the question-only API contract before changing UI or fetching.
            if (!input || typeof input !== "object" || Array.isArray(input) ||
                Object.keys(input).length !== 1 || !Object.prototype.hasOwnProperty.call(input, "question")) {
              throw new Error("Only a question is accepted.");
            }
            const value = (input as { question?: unknown }).question;
            if (typeof value !== "string") throw new Error("question is required.");
            const answer = await ask(value);
            return answer ?? { answered: false, error: "Knowledge assistant unavailable." };
          },
        },
        { signal: lifecycle.signal },
      );
      void Promise.resolve(registration).catch(() => lifecycle.abort());
    } catch {
      lifecycle.abort();
    }
    return () => lifecycle.abort();
  }, [ask]);

  async function askManually(value: string, suggested = false) {
    // Share the synchronous lock across the form and initial suggestions.
    // Once a conversation starts, queued callbacks from hidden suggestions
    // must not change the draft or replace the current answer.
    if (asking || manualQuestionInFlight.current ||
        (suggested && latestQuestionRequest.current !== 0)) return;
    // Unlike a browser-tool call, a rejected manual draft needs visible feedback.
    // Keep this separate from conversation and support errors.
    if (!isValidKnowledgeQuestion(value.trim())) {
      setQuestionError(true);
      return;
    }
    if (questionError) setQuestionError(false);
    manualQuestionInFlight.current = true;
    try {
      if (suggested) setQuestion(value);
      await ask(value);
    } finally {
      manualQuestionInFlight.current = false;
    }
  }

  async function submitQuestion(event: FormEvent) {
    event.preventDefault();
    await askManually(question);
  }

  // Preserve the submitted draft and ignore queued callbacks from obsolete forms.
  function editEscalationField(setField: (value: string) => void, value: string) {
    if (!result || result !== activeEscalationResult.current || escalationInFlight.current ||
        lastSubmittedQuestionRequest.current === latestQuestionRequest.current) return;
    setField(value);
  }

  async function sendToHuman(event: FormEvent) {
    event.preventDefault();
    const questionRequestId = latestQuestionRequest.current;
    if (!result || result !== activeEscalationResult.current || escalationInFlight.current || lastSubmittedQuestionRequest.current === questionRequestId) return;
    const arabicRequest = result.language === "ar" || /[\u0600-\u06ff]/.test(lastQuestion);
    // Match the support endpoint's question limits and control policy before
    // starting a request; keep the raw draft available for correction.
    if (supportQuestion.trim().length < 10 || supportQuestion.trim().length > 2000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(supportQuestion) ||
        /[\ud800-\udfff]/u.test(supportQuestion)) {
      setError(arabicRequest ? "يرجى التحقق من طول السؤال والأحرف المستخدمة." : "Please check your question length and characters.");
      return;
    }
    escalationInFlight.current = true;
    setSending(true);
    setError("");
    const rejectedMessage = arabicRequest ? "تعذر إرسال طلب الدعم." : "The support request could not be sent.";
    // A lost or malformed confirmation may follow a committed ticket.
    let failureMessage = arabicRequest
      ? "تعذر تأكيد وصول طلب الدعم، وربما تم تسجيله بالفعل؛ تحقق قبل إعادة الإرسال."
      : "We could not confirm whether your support request was received. It may already have been saved; check before resending.";
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A timeout cannot prove that the server did not create the ticket.
      // Bound both headers and body without automatically submitting again.
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          failureMessage = arabicRequest
            ? "انتهت مهلة تأكيد طلب الدعم. ربما تم تسجيله بالفعل؛ تحقق قبل إعادة الإرسال."
            : "Support confirmation timed out. Your request may already have been saved; check before resending.";
          reject(new Error("Support confirmation deadline exceeded"));
          controller.abort();
        }, 10_000);
      });
      const { response, data } = await Promise.race([
        (async () => {
          const response = await fetch("/api/support/tickets", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // Keep URL parameters out of the Referer without suppressing the POST Origin.
            referrerPolicy: "origin",
            // Do not forward private POST bodies to a redirected destination.
            redirect: "error",
            body: JSON.stringify({
              name,
              email,
              question: supportQuestion,
              pageUrl: window.location.pathname,
              companyWebsite: honeypot,
            }),
            signal: controller.signal,
          });
          controller.signal.throwIfAborted();
          // A gateway 408 can follow a committed ticket; retain uncertain confirmation guidance.
          if (response.status >= 400 && response.status < 500 && response.status !== 408) failureMessage = rejectedMessage;
          const data = response.status === 429 ? null :
            (await response.json()) as { reference?: unknown; accessKey?: unknown; status?: unknown; error?: unknown } | null;
          return { response, data };
        })(),
        deadline,
      ]);
      // Do not display arbitrary upstream errors or transport diagnostics.
      if (response.status === 429) {
        failureMessage = arabicRequest ? "تم تجاوز حد طلبات الدعم، يرجى الانتظار قبل إعادة المحاولة." : "Too many support requests. Please wait before trying again.";
        throw new Error("Support rate limit");
      }
      if (!response.ok) {
        if (response.status === 400) {
          switch (data?.error) {
            case "Please enter a valid name.":
              failureMessage = arabicRequest ? "يرجى إدخال اسم صالح." : "Please enter a valid name.";
              break;
            case "Please enter a valid email address.":
              failureMessage = arabicRequest ? "يرجى إدخال بريد إلكتروني صالح." : "Please enter a valid email address.";
              break;
            case "Question must be between 10 and 2,000 characters.":
              failureMessage = arabicRequest ? "يرجى التحقق من طول السؤال والأحرف المستخدمة." : "Please check your question length and characters.";
              break;
          }
        }
        throw new Error("Support request rejected");
      }
      // Accept only the server's actual creation contract. Malformed
      // credentials must never replace an existing private ticket or be saved.
      if (response.status !== 201 || !data ||
          typeof data.reference !== "string" || !/^RCV-[A-Z0-9]+-[A-F0-9]{6}$/.test(data.reference) ||
          typeof data.accessKey !== "string" || !/^[a-f0-9]{36}$/.test(data.accessKey) ||
          data.status !== "open") {
        throw new Error("The support request could not be confirmed.");
      }
      const stored: StoredTicket = {
        reference: data.reference,
        accessKey: data.accessKey,
        question: supportQuestion,
        status: data.status,
      };
      // Invalidate a lookup for the previous ticket before replacing it.
      ++latestTicketStatusRequest.current;
      ticketStatusInFlight.current = false;
      activeTicket.current = stored;
      setChecking(false);
      setTicketError("");
      setTicket(stored);
      // The ticket is already saved on the server. Storage being blocked must
      // not turn a successful request into a false error or a duplicate.
      try {
        window.localStorage.setItem(ticketStorageKey, JSON.stringify(stored));
        setTicketStorageFailed(false);
      } catch {
        setTicketStorageFailed(true);
        // Display the reference in the active assistant session.
      }
      lastSubmittedQuestionRequest.current = questionRequestId;
      if (questionRequestId === latestQuestionRequest.current) setShowEscalation(false);
    } catch {
      if (questionRequestId === latestQuestionRequest.current) {
        setError(failureMessage);
      }
    } finally {
      clearTimeout(timer);
      escalationInFlight.current = false;
      setSending(false);
    }
  }

  async function checkTicket() {
    const currentTicket = activeTicket.current;
    // Ignore queued clicks from obsolete cards and duplicate clicks before React rerenders.
    if (!currentTicket || ticket !== currentTicket || ticketStatusInFlight.current) return;
    ticketStatusInFlight.current = true;
    const requestId = ++latestTicketStatusRequest.current;
    // Capture storage before the lookup in case a cross-tab event is still queued
    // when the response arrives. A blocked storage read must not prevent tracking.
    let savedAtStart: string | null | undefined;
    try {
      savedAtStart = window.localStorage.getItem(ticketStorageKey);
      // A queued click can precede delivery of another tab's removal event.
      // Only session-only tickets may be checked without a saved record.
      if (savedAtStart === null && !ticketStorageFailed) {
        clearActiveTicket();
        return;
      }
      // A replacement may already be saved while its storage event is queued.
      // Do not send obsolete private credentials or overwrite the replacement.
      if (savedAtStart) {
        const replacement = parseStoredTicket(savedAtStart);
        if (replacement && (replacement.reference !== currentTicket.reference ||
            replacement.accessKey !== currentTicket.accessKey)) {
          activeTicket.current = replacement;
          ticketStatusInFlight.current = false;
          setChecking(false);
          setTicketError("");
          setTicket(replacement);
          setTicketStorageFailed(false);
          return;
        }
      }
    } catch {
      // Keep tracking available in this session.
    }
    setChecking(true);
    setTicketError("");
    let failure: "unavailable" | "not-found" = "unavailable";
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A read-only lookup must release the UI even when headers or the body
      // stall. Late transport completions cannot update the ticket or storage.
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error("Ticket lookup deadline exceeded"));
          controller.abort();
        }, 10_000);
      });
      const { response, data } = await Promise.race([
        (async () => {
          const response = await fetch("/api/support/tickets/status", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // Keep URL parameters out of the Referer without suppressing the POST Origin.
            referrerPolicy: "origin",
            // Do not forward private POST bodies to a redirected destination.
            redirect: "error",
            body: JSON.stringify({ reference: currentTicket.reference, accessKey: currentTicket.accessKey }),
            signal: controller.signal,
          });
          controller.signal.throwIfAborted();
          const data = response.ok
            ? (await response.json()) as { publicId?: unknown; status?: unknown; humanReply?: unknown; updatedAt?: unknown } | null
            : null;
          return { response, data };
        })(),
        deadline,
      ]);
      // Status codes, not arbitrary response bodies, determine public guidance.
      if (!response.ok) {
        if (response.status === 404) failure = "not-found";
        throw new Error("Ticket lookup rejected");
      }
      if (requestId !== latestTicketStatusRequest.current) return;
      // Never replace a private reply with a malformed or unrelated response.
      if (response.status !== 200 || !data || data.publicId !== currentTicket.reference ||
          (data.status !== "open" && data.status !== "answered") ||
          (data.humanReply !== null && typeof data.humanReply !== "string") ||
          (data.status === "open" && data.humanReply !== null) ||
          (data.status === "answered" && (typeof data.humanReply !== "string" || !data.humanReply.trim())) ||
          !isTicketTimestamp(data.updatedAt)) {
        throw new Error("The ticket could not be checked.");
      }
      const updated: StoredTicket = { ...currentTicket, status: data.status, humanReply: data.humanReply, updatedAt: data.updatedAt };
      // Never write over a newer ticket or status saved in another tab,
      // even when its storage event has not yet been delivered.
      try {
        const saved = window.localStorage.getItem(ticketStorageKey);
        // A removed saved ticket must not be recreated by an in-flight lookup
        // even when the browser has not delivered the storage event yet.
        if (typeof savedAtStart === "string" && saved === null) {
          clearActiveTicket();
          return;
        }
        if (savedAtStart !== undefined && saved && saved !== savedAtStart) {
          const newer = parseStoredTicket(saved);
          if (newer && (newer.reference !== currentTicket.reference || newer.accessKey !== currentTicket.accessKey ||
              (hasNewerTicketStatus(newer, currentTicket) && !hasNewerTicketStatus(updated, newer)))) {
            activeTicket.current = newer;
            setTicket(newer);
            setTicketStorageFailed(false);
            return;
          }
        }
      } catch {
        // Damaged or blocked storage cannot replace a valid active ticket.
      }
      if (hasNewerTicketStatus(currentTicket, updated)) return;
      activeTicket.current = updated;
      setTicket(updated);
      try {
        window.localStorage.setItem(ticketStorageKey, JSON.stringify(updated));
        setTicketStorageFailed(false);
      } catch {
        setTicketStorageFailed(true);
        // The latest reply remains available in the active session.
      }
    } catch {
      if (requestId === latestTicketStatusRequest.current) {
        // A failed lookup must also respect removal before the storage event.
        try {
          if (typeof savedAtStart === "string" && window.localStorage.getItem(ticketStorageKey) === null) {
            clearActiveTicket();
            return;
          }
        } catch {
          // A blocked read cannot invalidate the active session.
        }
        setTicketError(failure);
      }
    } finally {
      clearTimeout(timer);
      if (requestId === latestTicketStatusRequest.current) {
        ticketStatusInFlight.current = false;
        setChecking(false);
      }
    }
  }

  const arabic = result?.language === "ar" || /[\u0600-\u06ff]/.test(lastQuestion) || (!lastQuestion && pageArabic);
  const suggestions = pageArabic ? suggestionsAr : suggestionsEn;

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button className="fixed bottom-5 right-5 z-40 h-12 rounded-full bg-[#07111f] px-4 font-bold text-white shadow-[0_18px_50px_rgba(7,17,31,.3)] hover:bg-blue-700 sm:h-13 sm:px-5" aria-label={pageArabic ? "اسأل Recomvia" : "Ask Recomvia"}>
          <MessageCircleQuestion className="size-5" />
          <span className="hidden sm:inline">{pageArabic ? "اسأل Recomvia" : "Ask Recomvia"}</span>
        </Button>
      </SheetTrigger>
      <SheetContent dir={pageArabic ? "rtl" : "ltr"} className="w-full gap-0 border-slate-200 bg-slate-50 p-0 sm:max-w-[480px]">
        <SheetHeader className="border-b border-white/10 bg-[#07111f] px-6 py-6 text-white">
          <div className="flex items-center gap-3">
            <span className="grid size-11 place-items-center rounded-2xl bg-gradient-to-br from-blue-600 to-violet-600 shadow-lg"><Bot className="size-5" /></span>
            <div>
              <SheetTitle className="text-lg text-white">{pageArabic ? "مساعد Recomvia" : "Recomvia Assistant"}</SheetTitle>
              <SheetDescription className="mt-1 flex items-center gap-1.5 text-xs text-slate-300"><ShieldCheck className="size-3.5 text-cyan-300" />{pageArabic ? "إجابات من المحتوى المعتمد" : "Grounded in our approved knowledge"}</SheetDescription>
            </div>
          </div>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto px-5 py-6">
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
            <div className="flex gap-3">
              <span className="grid size-8 shrink-0 place-items-center rounded-xl bg-blue-50 text-blue-700"><Sparkles className="size-4" /></span>
              <div>
                <p className="text-sm font-extrabold text-slate-900">{pageArabic ? "اسأل بالعربية أو الإنجليزية" : "Ask in English or Arabic"}</p>
                <p className="mt-1 text-xs leading-5 text-slate-500">{pageArabic ? "أجيب من الأسئلة الشائعة وأبحاث Recomvia المعتمدة. وإذا لم توجد إجابة موثوقة أحيل السؤال إلى إنسان." : "I answer from Recomvia’s FAQs and research. If the answer is not there, I route it to a human."}</p>
              </div>
            </div>
          </div>

          {!lastQuestion && (
            <div className="mt-5 space-y-2">
              <p className="text-[11px] font-bold uppercase tracking-[.14em] text-slate-400">{pageArabic ? "جرّب سؤالًا" : "Try a question"}</p>
              {suggestions.map((item) => (
                <button key={item} type="button" onClick={() => askManually(item, true)} className="flex w-full items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 text-start text-sm font-semibold text-slate-700 transition hover:border-blue-300 hover:text-blue-700">
                  <span dir={/[\u0600-\u06ff]/.test(item) ? "rtl" : "ltr"}>{item}</span><ArrowRight className="size-4 shrink-0" />
                </button>
              ))}
            </div>
          )}

          {lastQuestion && (
            <div className="mt-5 rounded-2xl bg-[#07111f] p-4 text-sm leading-6 text-white" dir={arabic ? "rtl" : "ltr"}>
              {lastQuestion}
            </div>
          )}

          {asking && <div role="status" className="mt-4 flex items-center gap-2 rounded-2xl border border-blue-100 bg-blue-50 p-4 text-sm font-semibold text-blue-700"><Loader2 className="size-4 animate-spin" />{arabic ? "نبحث في المحتوى المعتمد…" : "Searching approved content…"}</div>}

          {result?.answered && (
            <div className="mt-4 rounded-2xl border border-emerald-200 bg-white p-5 shadow-sm" dir={result.language === "ar" ? "rtl" : "ltr"}>
              <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-[.12em] text-emerald-700"><CheckCircle2 className="size-4" />{result.language === "ar" ? "إجابة موثقة" : "Supported answer"}</div>
              {result.title && <h3 className="mt-3 font-extrabold text-slate-900">{result.title}</h3>}
              <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-slate-600">{result.answer}</p>
              {result.sourceUrl && <Link href={result.sourceUrl} className="mt-4 inline-flex items-center gap-1.5 text-sm font-bold text-blue-700">{result.sourceLabel || (result.language === "ar" ? "عرض المصدر" : "View source")}<ExternalLink className="size-3.5" /></Link>}
            </div>
          )}

          {result && !result.answered && (
            <div className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-5" dir={result.language === "ar" ? "rtl" : "ltr"}>
              <div className="flex items-center gap-2 text-sm font-extrabold text-amber-900"><Headphones className="size-4" />{result.language === "ar" ? "هذا السؤال يحتاج إلى إنسان" : "This question needs a human"}</div>
              <p className="mt-2 text-sm leading-6 text-amber-800">{result.language === "ar" ? "لم أجد إجابة موثوقة داخل المحتوى المعتمد، لذلك لن أخمّن. يمكنك إرسال السؤال إلى خدمة العملاء." : "I could not find a supported answer in the approved content, so I will not guess. You can send it to customer service."}</p>
            </div>
          )}

          {showEscalation && (
            <form onSubmit={sendToHuman} aria-busy={sending} className="mt-4 space-y-3 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm" dir={arabic ? "rtl" : "ltr"}>
              <div><p className="font-extrabold text-slate-900">{arabic ? "إرسال إلى خدمة العملاء" : "Send to customer service"}</p><p className="mt-1 text-xs leading-5 text-slate-500">{arabic ? "سننشئ تذكرة خاصة برقم متابعة، وسيظهر الرد البشري داخل المساعد." : "We’ll create a private ticket with a tracking reference. The human reply will appear here."}</p></div>
              <Input aria-label={arabic ? "الاسم" : "Name"} autoComplete="name" value={name} disabled={sending} onChange={(event) => editEscalationField(setName, event.target.value)} placeholder={arabic ? "الاسم" : "Name"} minLength={2} maxLength={80} required className="h-11 rounded-xl" />
              <Input aria-label={arabic ? "البريد الإلكتروني" : "Email address"} autoComplete="email" value={email} disabled={sending} onChange={(event) => editEscalationField(setEmail, event.target.value)} placeholder={arabic ? "البريد الإلكتروني" : "Email address"} type="email" required className="h-11 rounded-xl" dir="ltr" />
              <Textarea aria-label={arabic ? "سؤال الدعم" : "Support question"} dir="auto" value={supportQuestion} disabled={sending} onChange={(event) => editEscalationField(setSupportQuestion, event.target.value)} minLength={10} maxLength={2000} required className="min-h-28 rounded-xl" />
              <div className="sr-only" aria-hidden="true"><label>Company website<input tabIndex={-1} autoComplete="off" value={honeypot} disabled={sending} onChange={(event) => editEscalationField(setHoneypot, event.target.value)} /></label></div>
              <Button type="submit" disabled={sending} className="h-11 w-full rounded-xl bg-blue-600 font-bold">{sending ? <><Loader2 className="size-4 animate-spin" />{arabic ? "جارٍ الإرسال…" : "Sending…"}</> : <><Send className="size-4" />{arabic ? "إنشاء تذكرة" : "Create support ticket"}</>}</Button>
            </form>
          )}

          {ticket && (
            <div className="mt-4 rounded-2xl border border-blue-200 bg-blue-50 p-5" dir={pageArabic ? "rtl" : "ltr"}>
              <div className="flex items-start justify-between gap-3"><div><p className="text-xs font-bold uppercase tracking-[.12em] text-blue-600">{pageArabic ? "الدعم البشري" : "Human support"}</p><p className="mt-1 font-mono text-sm font-extrabold text-slate-900">{ticket.reference}</p></div><span className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${ticket.status === "answered" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>{ticket.status === "answered" ? (pageArabic ? "تم الرد" : "Answered") : (pageArabic ? "بانتظار الرد" : "Waiting")}</span></div>
              <p role="status" className="mt-3 text-xs leading-5 text-slate-600">{ticketStorageFailed ? (pageArabic ? "تعذر حفظ أحدث بيانات التذكرة في هذا المتصفح. يمكنك متابعة الرد في الجلسة الحالية، لكن قد تفقد إمكانية المتابعة بعد إعادة تحميل الصفحة أو إغلاقها. احتفظ بهذا الرقم." : "This browser could not save the latest ticket details. You can still check the reply in this session, but may lose tracking after reloading or closing the page. Keep this reference.") : (pageArabic ? "احتفظ بهذا الرقم. يُحفظ مفتاح الوصول الخاص في هذا المتصفح فقط لتسهيل متابعة الحالة." : "Save this reference. Your private access key is stored only in this browser for convenient status checks.")}</p>
              {ticket.humanReply ? <div className="mt-4 rounded-xl border border-emerald-200 bg-white p-4"><p className="text-xs font-bold text-emerald-700">{pageArabic ? "رد خدمة العملاء" : "Human reply"}</p><p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700">{ticket.humanReply}</p></div> : <div className="mt-3 flex items-center gap-2 text-xs font-semibold text-slate-600"><Clock3 className="size-3.5" />{pageArabic ? "سيظهر الرد هنا بعد أن يجيب الفريق." : "A reply will appear here after the team answers."}</div>}
              {ticketError && <p className="mt-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{ticketError === "not-found" ? (pageArabic ? "تعذر العثور على التذكرة باستخدام بيانات المتابعة المحفوظة." : "The ticket could not be found with the saved tracking details.") : (pageArabic ? "تعذر التحقق من التذكرة الآن، حاول مرة أخرى." : "The ticket could not be checked. Please try again.")}</p>}
              <Button type="button" variant="outline" onClick={() => void checkTicket()} disabled={checking} className="mt-4 h-10 w-full rounded-xl border-blue-200 bg-white font-bold text-blue-700">{checking ? <><Loader2 className="size-4 animate-spin" />{pageArabic ? "جارٍ التحقق…" : "Checking…"}</> : (pageArabic ? "تحقق من الرد البشري" : "Check for a human reply")}</Button>
            </div>
          )}

          {error && <p className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{error}</p>}
        </div>

        <form onSubmit={submitQuestion} aria-busy={asking} className="border-t border-slate-200 bg-white p-4">
          <div className="flex gap-2">
            <Input aria-label={pageArabic ? "اكتب سؤالك" : "Ask a question"} dir="auto" value={question} aria-invalid={questionError || undefined} aria-describedby={questionError ? "assistant-question-validation-error" : undefined} onChange={(event) => { setQuestion(event.target.value); if (questionError) setQuestionError(false); }} placeholder="Ask a question / اكتب سؤالك" maxLength={600} className="h-11 rounded-xl" />
            <Button type="submit" size="icon" disabled={asking || question.trim().length < 2} className="size-11 shrink-0 rounded-xl bg-blue-600" aria-label={pageArabic ? "أرسل السؤال" : "Send question"}><Send className="size-4" /></Button>
          </div>
          {questionError && <p id="assistant-question-validation-error" role="alert" className="mt-2 text-xs font-semibold text-red-700">{pageArabic || /[\u0600-\u06ff]/.test(question) ? "يرجى كتابة سؤال من 2 إلى 600 حرف والتأكد من سلامة الأحرف." : "Please enter a question of 2 to 600 characters with valid text."}</p>}
          <p className="mt-2 text-center text-[11px] text-slate-400">{pageArabic ? "تعتمد الإجابات على محتوى Recomvia، وتُحال الأسئلة غير المدعومة إلى إنسان." : "Answers cite Recomvia content. Unsupported questions go to a human."}</p>
        </form>
      </SheetContent>
    </Sheet>
  );
}
