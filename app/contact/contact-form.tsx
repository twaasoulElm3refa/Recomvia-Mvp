"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, Send } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { planById } from "@/lib/plans";
import type { SiteLocale } from "@/lib/site-locale";

const ticketStorageKey = "recomvia-support-ticket";

// Match the server mailbox shape; the server still authoritatively validates every ticket.
function validEmail(value: string) {
  // A syntactically plausible address must be deliverable as a single mailbox,
  // not a comma-separated header value or a malformed DNS name.
  if (value.length > 254 || /[\s,;<>()[\]:"\\]/u.test(value)) return false;
  const at = value.indexOf("@");
  if (at < 1 || at !== value.lastIndexOf("@")) return false;
  const local = value.slice(0, at);
  const labels = value.slice(at + 1).split(".");
  if (local.length > 64 || local.startsWith(".") || local.endsWith(".") ||
      local.includes("..") || labels.length < 2) return false;
  return labels.every((label) =>
    label.length <= 63 &&
    /^[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?$/u.test(label),
  );
}

const copy = {
  en: {
    failed: "Your message could not be sent.", invalidName: "Please enter a valid name.", invalidEmail: "Please enter a valid email address.", invalidQuestion: "Please check your message length and characters.", rateLimited: "Too many support requests. Please wait before trying again.", shortMessage: "Please enter at least 10 characters in your message.", successTitle: "Your message is with our team", successText: "A customer service ticket has been created. You can follow the human reply through the Recomvia assistant in this browser.", again: "Send another message",
    timedOut: "We could not confirm whether your message was received. It may already have been sent. Check before sending it again.",
    trackingUnavailable: "Your message was sent, but this browser could not save the private tracking credentials. You may not be able to retrieve the reply here. Keep the reference below and do not send the same message again.",
    name: "Name", namePlaceholder: "Your name", email: "Email", topic: "Topic", message: "Message", messagePlaceholder: "Tell us what you need", website: "Company website", sending: "Sending…", send: "Send to our team", privacy: "A private tracking reference is created for every message. No public conversation is created.",
    categories: [["Product & sales", "Product & sales"], ["Technical support", "Technical support"], ["Expert services", "Expert services"], ["Partnerships & media", "Partnerships & media"]],
  },
  ar: {
    failed: "تعذر إرسال رسالتك.", invalidName: "يرجى إدخال اسم صالح.", invalidEmail: "يرجى إدخال بريد إلكتروني صالح.", invalidQuestion: "يرجى التحقق من طول الرسالة والأحرف المستخدمة.", rateLimited: "تجاوزت الحد المسموح لطلبات الدعم، يرجى الانتظار قبل إعادة المحاولة.", shortMessage: "يرجى كتابة رسالة لا تقل عن 10 أحرف.", successTitle: "وصلت رسالتك إلى فريقنا", successText: "أُنشئت تذكرة لخدمة العملاء، ويمكنك متابعة الرد البشري من خلال مساعد Recomvia في هذا المتصفح.", again: "إرسال رسالة أخرى",
    timedOut: "تعذر تأكيد وصول رسالتك، وقد تكون أُرسلت بالفعل. يرجى التحقق قبل إرسالها مرة أخرى.",
    trackingUnavailable: "أُرسلت رسالتك، لكن هذا المتصفح لم يتمكن من حفظ بيانات المتابعة الخاصة. قد لا تتمكن من استرجاع الرد هنا. احتفظ بالرقم أدناه ولا تُرسل الرسالة نفسها مرة أخرى.",
    name: "الاسم", namePlaceholder: "اكتب اسمك", email: "البريد الإلكتروني", topic: "الموضوع", message: "الرسالة", messagePlaceholder: "اكتب ما تحتاج إليه", website: "موقع الشركة", sending: "جارٍ الإرسال…", send: "إرسال إلى فريقنا", privacy: "يُنشأ رقم متابعة خاص لكل رسالة، ولا تُنشأ أي محادثة عامة.",
    categories: [["Product & sales", "المنتج والمبيعات"], ["Technical support", "الدعم التقني"], ["Expert services", "خدمات الخبراء"], ["Partnerships & media", "الشراكات والإعلام"]],
  },
} as const;

export function ContactForm({ locale }: { locale: SiteLocale }) {
  const t = copy[locale];
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [category, setCategory] = useState("Product & sales");
  const [message, setMessage] = useState("");
  const [companyWebsite, setCompanyWebsite] = useState("");
  const [sending, setSending] = useState(false);
  // State updates are asynchronous; lock immediately, including before a rerender.
  const submissionLocked = useRef(false);
  const [error, setError] = useState("");
  const [reference, setReference] = useState("");
  const [trackingSaved, setTrackingSaved] = useState(false);
  const [interest, setInterest] = useState<{ plan: string | null; credits: boolean; scan: string | null } | null>(null);
  useEffect(() => {
    // URL is browser-owned state; read it after hydration without a synchronous
    // render cascade, and cancel if the page is unmounted immediately.
    const timer = window.setTimeout(() => {
      const query = new URLSearchParams(window.location.search);
      // Never silently choose the first of conflicting enquiry selectors.
      // Leave the ordinary contact form available without attaching an ambiguous report.
      if (["plan", "product", "scan"].some((key) => query.getAll(key).length > 1)) return;
      // A plan enquiry and a product enquiry are mutually exclusive.
      // Do not let a crafted link silently select one or bypass the message minimum.
      if (query.has("plan") && query.has("product")) return;
      const plan = planById(query.get("plan"));
      const scan = query.get("scan");
      if ((plan && plan.billing !== "free") || query.get("product") === "fix-credits") {
        setInterest({ plan: plan && plan.billing !== "free" ? plan.id : null, credits: query.get("product") === "fix-credits", scan: scan && /^[a-zA-Z0-9_-]{1,100}$/.test(scan) ? scan : null });
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const selectedPlan = planById(interest?.plan);
  const interestText = selectedPlan
    ? `${selectedPlan.name[locale]} · ${selectedPlan.price.amount} ${selectedPlan.price.cadence[locale]}${interest?.scan ? ` · ${locale === "ar" ? "التقرير" : "Report"} ${interest.scan}` : ""}`
    : interest?.credits ? (locale === "ar" ? "نقاط الإصلاح" : "Fix Credits") : "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (submissionLocked.current) return;
    // Validate the actual message before adding the category prefix; whitespace
    // or a short draft must not become a ticket solely because of that prefix.
    const cleanMessage = message.trim();
    const question = `[${category}] ${interestText ? `[Plan enquiry: ${interestText}] ` : ""}${cleanMessage}`;
    // Match the support endpoint's unsafe-text policy before trimming.
    // Keep valid supplementary characters and ordinary multiline messages intact.
    const unsafeSingleLine = /[\u0000-\u001f\u007f-\u009f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/;
    const malformedUnicode = /[\ud800-\udfff]/u;
    if (name.trim().length < 2 || name.trim().length > 80 || unsafeSingleLine.test(name) || malformedUnicode.test(name)) {
      setError(t.invalidName);
      return;
    }
    if (!validEmail(email.trim().toLowerCase()) || unsafeSingleLine.test(email) || malformedUnicode.test(email)) {
      setError(t.invalidEmail);
      return;
    }
    if (message.length > 1800 || question.length > 2000 ||
        /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(message) || malformedUnicode.test(message)) {
      setError(t.invalidQuestion);
      return;
    }
    if (!interestText && cleanMessage.length < 10) {
      setError(t.shortMessage);
      return;
    }
    submissionLocked.current = true;
    setSending(true);
    setError("");
    // Never render arbitrary upstream response text or browser exception details.
    // A lost or malformed response can follow a committed ticket. Only an
    // explicit client rejection is safe to describe as not sent.
    let failureMessage: string = t.timedOut;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Cover headers and response body without retrying a potentially committed POST.
      const deadline = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          failureMessage = t.timedOut;
          reject(new Error("Contact submission deadline exceeded"));
          controller.abort();
        }, 10_000);
      });
      const { response, data } = await Promise.race([
        (async () => {
          const response = await fetch("/api/support/tickets", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // Keep query parameters out of the Referer while retaining the POST Origin.
            referrerPolicy: "origin",
            // Never forward personal contact details through an unexpected redirect.
            redirect: "error",
            body: JSON.stringify({ name, email, question, pageUrl: locale === "ar" ? "/ar/contact" : "/contact", companyWebsite }),
            signal: controller.signal,
          });
          controller.signal.throwIfAborted();
          // A gateway HTTP timeout can follow a committed POST, just like a lost response.
          if (response.status >= 400 && response.status < 500 && response.status !== 408) failureMessage = t.failed;
          // An upstream rate limit may not have a JSON body.
          const data = response.status === 429 ? null : (await response.json()) as { reference?: unknown; accessKey?: unknown; status?: unknown; error?: unknown } | null;
          return { response, data };
        })(),
        deadline,
      ]);
      if (response.status === 429) {
        failureMessage = t.rateLimited;
        throw new Error("Support rate limited");
      }
      if (!response.ok) {
        if (response.status === 400) {
          // Recognize only the documented field validation messages.
          if (data?.error === "Please enter a valid name.") failureMessage = t.invalidName;
          else if (data?.error === "Please enter a valid email address.") failureMessage = t.invalidEmail;
          else if (data?.error === "Question must be between 10 and 2,000 characters.") failureMessage = t.invalidQuestion;
        }
        throw new Error("Support request rejected");
      }
      // Use the same creation contract as the assistant's private ticket tracker.
      // An invalid response must not overwrite an existing tracking credential.
      if (response.status !== 201 || !data ||
          typeof data.reference !== "string" || !/^RCV-[A-Z0-9]+-[A-F0-9]{6}$/.test(data.reference) ||
          typeof data.accessKey !== "string" || !/^[a-f0-9]{36}$/.test(data.accessKey) ||
          data.status !== "open") {
        throw new Error(t.failed);
      }
      // The ticket already exists on the server. A blocked storage API must not
      // turn a successful submission into a visible failure or duplicate ticket.
      let saved = false;
      try {
        window.localStorage.setItem(ticketStorageKey, JSON.stringify({ reference: data.reference, accessKey: data.accessKey, question, status: data.status }));
        saved = true;
        // Storage events do not fire in the same document that writes the ticket.
        window.dispatchEvent(new Event("recomvia-support-ticket-created"));
      } catch {
        // A saved ticket remains valid even if the assistant notification fails.
      }
      setTrackingSaved(saved);
      setReference(data.reference);
      setMessage("");
    } catch {
      submissionLocked.current = false;
      setError(failureMessage);
    } finally {
      clearTimeout(timer);
      setSending(false);
    }
  }

  if (reference) {
    return (
      <div className="rounded-[24px] border border-emerald-200 bg-emerald-50 p-7 text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-2xl bg-emerald-600 text-white"><CheckCircle2 className="size-6" /></span>
        <h2 className="mt-5 text-2xl font-extrabold text-slate-900">{t.successTitle}</h2>
        <p role="status" className="mt-2 text-sm leading-6 text-slate-600">{trackingSaved ? t.successText : t.trackingUnavailable}</p>
        <p className="mx-auto mt-5 w-fit rounded-xl border border-emerald-200 bg-white px-4 py-2 font-mono text-sm font-extrabold text-emerald-800">{reference}</p>
        <Button type="button" variant="outline" onClick={() => { submissionLocked.current = false; setReference(""); }} className="mt-5 rounded-xl border-emerald-200 bg-white font-bold">{t.again}</Button>
      </div>
    );
  }

  return (
    <form onSubmit={submit} aria-busy={sending} className="space-y-5 rounded-[26px] border border-slate-200 bg-white p-6 shadow-[0_24px_70px_rgba(7,17,31,.08)] sm:p-8">
      {interestText && <div className="rounded-2xl border border-blue-200 bg-blue-50 p-4"><p className="font-bold text-blue-950">{interestText}</p><p className="mt-2 text-xs leading-6 text-blue-900">{locale === "ar" ? "هذه رسالة إلى فريق الدعم ولا تبدأ عملية دفع أو اشتراكًا. للاشتراك، استخدم صفحة الاشتراكات." : "This message to our team does not start checkout or a subscription. To subscribe, use the Subscriptions page."}</p></div>}
      <div className="grid gap-5 sm:grid-cols-2">
        <label className="space-y-2 text-sm font-bold text-slate-700">{t.name}<Input value={name} disabled={sending} onChange={(event) => { if (!submissionLocked.current) setName(event.target.value); }} minLength={2} maxLength={80} required placeholder={t.namePlaceholder} className="h-12 rounded-xl font-normal" /></label>
        <label className="space-y-2 text-sm font-bold text-slate-700">{t.email}<Input value={email} disabled={sending} onChange={(event) => { if (!submissionLocked.current) setEmail(event.target.value); }} type="email" required placeholder="you@company.com" className="h-12 rounded-xl font-normal" dir="ltr" /></label>
      </div>
      <label className="block space-y-2 text-sm font-bold text-slate-700">{t.topic}<Select dir={locale === "ar" ? "rtl" : "ltr"} value={category} disabled={sending} onValueChange={(value) => { if (!submissionLocked.current) setCategory(value); }}><SelectTrigger aria-label={t.topic} className="h-12 w-full rounded-xl font-normal"><SelectValue /></SelectTrigger><SelectContent>{t.categories.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent></Select></label>
      <label className="block space-y-2 text-sm font-bold text-slate-700">{t.message}<Textarea value={message} disabled={sending} onChange={(event) => { if (!submissionLocked.current) setMessage(event.target.value); }} minLength={interestText ? undefined : 10} maxLength={1800} required={!interestText} placeholder={t.messagePlaceholder} className="min-h-40 rounded-xl font-normal" dir="auto" /></label>
      <div className="hidden" aria-hidden="true"><label>{t.website}<input tabIndex={-1} autoComplete="off" value={companyWebsite} disabled={sending} onChange={(event) => { if (!submissionLocked.current) setCompanyWebsite(event.target.value); }} /></label></div>
      {error && <p className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm font-semibold text-red-700" role="alert">{error}</p>}
      <Button type="submit" disabled={sending} className="h-12 w-full rounded-xl bg-blue-600 text-base font-bold hover:bg-blue-700">{sending ? <><Loader2 className="size-4 animate-spin" />{t.sending}</> : <><Send className="size-4" />{t.send}</>}</Button>
      <p className="text-center text-xs leading-5 text-slate-400">{t.privacy}</p>
    </form>
  );
}
