"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, CheckCircle2, ExternalLink, Eye, FileSearch, LockKeyhole, ShieldCheck } from "lucide-react";
import { AppShell, StatusPill } from "@/app/components/app-shell";
import { NavigationLink as Link } from "@/app/components/navigation-link";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useSiteLocale } from "@/hooks/use-site-locale";
import { safeSourceUrl } from "@/lib/analysis-target";
import type { StoredFinding } from "@/db/product";
import type { FixProposalHistoryEntry } from "@/db/fix-review";
import { FixProposalHistory } from "@/app/components/fix-proposal-history";

type Finding = Pick<
  StoredFinding,
  "id" | "code" | "title" | "category" | "severity" | "status" |
  "explanation" | "evidence" | "sourceUrl"
>;
type Filter = "all" | "critical" | "high" | "other";
type ModelContext = {
  registerTool: (tool: Record<string, unknown>, options?: { signal?: AbortSignal }) => void | Promise<void>;
};
type Props = {
  scanId: string | null;
  targetName: string | null;
  hasWebsiteAudit: boolean;
  selectedAuditUnavailable: boolean;
  findings: Finding[];
  requestedFindingIds: string[];
  proposalHistory: FixProposalHistoryEntry[];
  reviewProposals: Array<{
    findingId: string;
    proposalId: string;
    proposalVersion: number;
    decision: string | null;
    decisionComment: string | null;
    scope: string;
    proposedText: string;
    rationale: string;
    rollbackPlan: string;
  }>;
};

const severityOrder: Record<Finding["severity"], number> = {
  critical: 0, high: 1, medium: 2, low: 3,
};
const severityAr = { critical: "حرج", high: "مرتفع", medium: "متوسط", low: "منخفض" };
const copy = {
  en: {
    title: "Fix Center", description: "Review actual findings from your saved website audit before proposing any change.",
    locked: "Execution locked", beta: "Evidence review only", notice: "No website is modified, no credit balance is charged, and no change is automatically approved.",
    scope: "Saved website analysis", missing: "No completed website audit yet", missingText: "Analyze a website to see real technical and content findings. A person or topic analysis does not create a website audit.",
    unavailable: "Selected website audit is unavailable", unavailableText: "This audit cannot be opened in Fix Center. Return to your dashboard to choose an eligible completed website audit.", dashboard: "Return to dashboard",
    clear: "No unresolved findings in this audit", clearText: "This does not guarantee visibility or recommend any website change.",
    start: "Analyze a website", report: "Open original report", exportEvidence: "Download review evidence (JSON)", exportNotice: "Private evidence only, not a website backup. The file may omit saved history at read limits. Store it securely.", issues: "Findings for review",
    all: "All", critical: "Critical", high: "High", other: "Other",
    view: "Inspect evidence", evidence: "Recorded evidence", explanation: "Why it matters", source: "Original source",
    noEvidence: "No evidence excerpt was stored for this finding.", noSource: "No public source URL was recorded.",
    status: "Observation", noCharge: "Pricing not yet available", noChargeNote: "Fix Credit prices and application workflows are not active. The report contains observations, not approved before-and-after edits.",
    contact: "Ask about Fix Credits", notFound: "No matching findings in this category.",
    reviewRequest: "Request human review", reviewRequested: "Review requested", reviewPending: "Sending request…",
    reviewError: "Could not save this review request. Please try again.",
    reviewTimeout: "Review confirmation timed out. The request may already have been saved; reload the page before retrying.",
    reviewNote: "A request only records this finding for human review; it does not authorize implementation or charge credits.",
    proposal: "Draft proposal", proposalScope: "Affected area", proposalReason: "Reason", proposalRollback: "Rollback plan",
    proposalNotice: "Proposed text has NOT been applied to your site. Viewing it does not approve a change or purchase Fix Credits.",
    acceptDraft: "Accept for planning only", changeDraft: "Request changes", decisionPending: "Saving your decision…",
    decisionInstructions: "Choose a planning decision only. Neither option authorizes implementation or a charge.",
    decisionCommentLabel: "Decision comment (required when requesting changes)",
    decisionSuccess: "Your decision has been recorded. It does not authorize implementation or a charge.",
    decisionError: "Unable to record this decision. Please try again.",
    decisionConflict: "This proposal or its decision may have changed. Copy your comment if needed, then reload the page and review the latest version before deciding.",
    decisionNote: "Explain the requested change (at least 10 characters).",
    decisionAccepted: "Accepted for planning — not for execution", decisionChanges: "Changes requested",
  },
  ar: {
    title: "مركز الإصلاح", description: "راجع الملاحظات الحقيقية من فحص موقعك المحفوظ قبل اقتراح أي تغيير.",
    locked: "التنفيذ مغلق", beta: "مراجعة الأدلة فقط", notice: "لن يُعدَّل أي موقع، ولن تُخصم نقاط، ولن تتم الموافقة تلقائيًا على أي تغيير.",
    scope: "فحص موقع محفوظ", missing: "لا يوجد فحص موقع مكتمل بعد", missingText: "ابدأ فحص موقع لعرض ملاحظاته التقنية والتحريرية الفعلية. تحليل الأشخاص والموضوعات لا ينشئ فحصًا تقنيًا للموقع.",
    unavailable: "فحص الموقع المحدد غير متاح", unavailableText: "لا يمكن فتح هذا الفحص في مركز الإصلاح. عد إلى لوحة التحكم لاختيار فحص موقع مكتمل ومؤهل.", dashboard: "العودة إلى لوحة التحكم",
    clear: "لا توجد ملاحظات معلقة في هذا الفحص", clearText: "هذه النتيجة ليست ضمانًا للظهور ولا تفويضًا بإجراء تغييرات على الموقع.",
    start: "ابدأ فحص موقع", report: "افتح التقرير الأصلي", exportEvidence: "تنزيل سجل المراجعة والأدلة (JSON)", exportNotice: "أدلة خاصة وليست نسخة احتياطية للموقع. قد لا يشمل الملف كامل السجل المحفوظ عند بلوغ حدود القراءة. احفظه في مكان آمن.", issues: "الملاحظات التي تحتاج مراجعة",
    all: "الكل", critical: "حرجة", high: "مرتفعة", other: "أخرى",
    view: "راجع الدليل", evidence: "الدليل المحفوظ", explanation: "أهمية الملاحظة", source: "المصدر الأصلي",
    noEvidence: "لم يُحفظ مقتطف دليل لهذه الملاحظة.", noSource: "لم يُحفظ رابط مصدر عام لهذه الملاحظة.",
    status: "الملاحظة", noCharge: "الأسعار غير مفعّلة", noChargeNote: "لم تُفتح أسعار نقاط الإصلاح أو آلية التنفيذ بعد. يعرض التقرير ملاحظات مرصودة لا تعديلات قبل وبعد معتمدة.",
    contact: "استفسر عن نقاط الإصلاح", notFound: "لا توجد ملاحظات مطابقة لهذا التصنيف.",
    reviewRequest: "اطلب مراجعة بشرية", reviewRequested: "طُلِبت المراجعة", reviewPending: "جارٍ إرسال الطلب…",
    reviewError: "تعذر حفظ طلب المراجعة، حاول مرة أخرى.",
    reviewTimeout: "انتهت مهلة تأكيد المراجعة. ربما حُفظ الطلب بالفعل؛ أعد تحميل الصفحة قبل إعادة المحاولة.",
    reviewNote: "يسجل الطلب الملاحظة للمراجعة البشرية فقط، ولا يسمح بتنفيذ التعديل أو خصم النقاط.",
    proposal: "مسودة التعديل المقترح", proposalScope: "النطاق المستهدف", proposalReason: "أسباب المقترح", proposalRollback: "خطة التراجع",
    proposalNotice: "لم يُنفذ هذا المقترح على موقعك. والاطلاع عليه لا يُعد موافقة على التغيير أو شراء نقاط الإصلاح.",
    acceptDraft: "أقبل المسودة لأغراض التخطيط فقط", changeDraft: "اطلب تعديل المسودة", decisionPending: "جارٍ حفظ القرار…",
    decisionInstructions: "اختر قرارًا لأغراض التخطيط فقط، ولا يسمح أي من الخيارين بتنفيذ تعديل أو تحصيل رسوم.",
    decisionCommentLabel: "تعليق القرار (مطلوب عند طلب التعديل)",
    decisionSuccess: "حُفظ قرارك، وهو لا يسمح بتنفيذ تعديل أو تحصيل رسوم.",
    decisionError: "تعذر حفظ قرارك، حاول مرة أخرى.",
    decisionConflict: "ربما تغيّر المقترح أو القرار المرتبط به، انسخ تعليقك إن لزم، ثم أعد تحميل الصفحة وراجع النسخة الأحدث قبل اتخاذ القرار.",
    decisionNote: "وضح التعديل المطلوب (10 حروف على الأقل).",
    decisionAccepted: "مقبولة للتخطيط، وليست للتنفيذ", decisionChanges: "طُلِبت تعديلات",
  },
} as const;

export function FixCenterExperience({ scanId, targetName, hasWebsiteAudit, selectedAuditUnavailable, findings, requestedFindingIds, reviewProposals, proposalHistory }: Props) {
  const ar = useSiteLocale() === "ar";
  const t = copy[ar ? "ar" : "en"];
  const [filter, setFilter] = useState<Filter>("all");
  const [selected, setSelected] = useState<Finding | null>(null);
  const [requested, setRequested] = useState<string[]>(requestedFindingIds);
  const [requesting, setRequesting] = useState(false);
  const reviewInFlight = useRef(false);
  const confirmedReviews = useRef(new Set(requestedFindingIds));
  const [requestError, setRequestError] = useState("");
  const [decisionComment, setDecisionComment] = useState("");
  const [decisionSending, setDecisionSending] = useState(false);
  const decisionInFlight = useRef(false);
  const currentSelection = useRef<Finding | null>(null);
  const confirmedDecisions = useRef(new Set<string>());
  const [decisionError, setDecisionError] = useState("");
  const [decisions, setDecisions] = useState<Record<string, string>>(() =>
    Object.fromEntries(reviewProposals.filter((item) => item.decision).map((item) => [item.proposalId, item.decision!])),
  );
  const unresolved = useMemo(
    () => findings.filter((finding) => finding.status !== "pass")
      .sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]),
    [findings],
  );
  const groups = useMemo(() => ({
    all: unresolved,
    critical: unresolved.filter((item) => item.severity === "critical"),
    high: unresolved.filter((item) => item.severity === "high"),
    other: unresolved.filter((item) => item.severity === "medium" || item.severity === "low"),
  }), [unresolved]);
  const openEvidence = useCallback((issueId: string) => {
    const finding = unresolved.find((item) => item.id === issueId);
    if (!finding) throw new Error("Finding not present in this account's report.");
    if (decisionInFlight.current || reviewInFlight.current) throw new Error("Wait for the current review action to finish.");
    const selection = { ...finding };
    currentSelection.current = selection;
    setSelected(selection);
    setRequestError("");
    setDecisionComment("");
    setDecisionError("");
    return {
      issueId: finding.id,
      scanId,
      title: finding.title,
      status: "evidence_opened",
      applicationEnabled: false,
      creditsCharged: 0,
    };
  }, [unresolved, scanId]);

  useEffect(() => {
    if (!unresolved.length) return;
    const context = (document as Document & { modelContext?: ModelContext }).modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    // Optional browser integration must not interrupt ordinary evidence review.
    try {
      const registration = context.registerTool({
        name: "stage_fix_preview",
        title: "Review evidence for a real Recomvia finding",
        description: "Show saved evidence for an existing website finding; do not generate, approve or apply a change, and do not charge Fix Credits.",
        inputSchema: {
          type: "object",
          properties: { issueId: { type: "string", enum: unresolved.map((item) => item.id) } },
          required: ["issueId"], additionalProperties: false,
        },
        annotations: { readOnlyHint: true, untrustedContentHint: true },
        execute: (input: unknown) => {
          if (lifecycle.signal.aborted) throw new Error("Evidence preview is no longer available.");
          if (!input || typeof input !== "object" || typeof (input as { issueId?: unknown }).issueId !== "string")
            throw new Error("issueId is required.");
          return openEvidence((input as { issueId: string }).issueId);
        },
      }, { signal: lifecycle.signal });
      void Promise.resolve(registration).catch(() => lifecycle.abort());
    } catch {
      lifecycle.abort();
    }
    return () => lifecycle.abort();
  }, [openEvidence, unresolved]);

  async function sendReviewRequest() {
    if (!scanId || !selected || currentSelection.current !== selected || reviewInFlight.current ||
        decisionInFlight.current || confirmedReviews.current.has(selected.id)) return;
    reviewInFlight.current = true;
    setRequesting(true);
    setRequestError("");
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = async () => {
        const response = await fetch("/api/fix-reviews", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ scanId, findingId: selected.id }),
        });
        if (controller.signal.aborted || !response.ok) throw new Error("Review request failed");
        const result: { request?: { findingId?: string }; executionEnabled?: boolean; approved?: boolean; creditsCharged?: number } =
          await response.json();
        return result;
      };
      const timeout = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          controller.abort();
          reject(new Error("Review confirmation timed out"));
        }, 10_000);
      });
      const result = await Promise.race([request(), timeout]);
      if (result.request?.findingId !== selected.id || result.executionEnabled !== false ||
          result.approved !== false || result.creditsCharged !== 0) throw new Error("Invalid review confirmation");
      confirmedReviews.current.add(selected.id);
      setRequested((current) => current.includes(selected.id) ? current : [...current, selected.id]);
    } catch {
      setRequestError(controller.signal.aborted ? t.reviewTimeout : t.reviewError);
    } finally {
      clearTimeout(deadline);
      reviewInFlight.current = false;
      setRequesting(false);
    }
  }

  const reportHref = scanId ? `/report?scan=${encodeURIComponent(scanId)}` : "/dashboard";
  const source = selected ? safeSourceUrl(selected.sourceUrl) : null;
  const selectedProposal = selected ? reviewProposals.find((proposal) => proposal.findingId === selected.id) : null;
  const selectedDecision = selectedProposal ? decisions[selectedProposal.proposalId] ?? null : null;

  async function decideOnDraft(decision: "accepted_for_planning" | "changes_requested") {
    if (!scanId || !selected || currentSelection.current !== selected || !selectedProposal ||
        selectedDecision || confirmedDecisions.current.has(selectedProposal.proposalId) || decisionInFlight.current || reviewInFlight.current) return;
    if (decision === "changes_requested" && decisionComment.trim().length < 10) {
      setDecisionError(t.decisionNote);
      return;
    }
    decisionInFlight.current = true;
    setDecisionSending(true);
    setDecisionError("");
    try {
      const response = await fetch("/api/fix-proposals/decision", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          scanId, proposalId: selectedProposal.proposalId,
          decision, comment: decisionComment.trim(),
        }),
      });
      const result: { code?: string; decision?: { proposalId?: string; decision?: string }; applied?: boolean; approvedForExecution?: boolean; creditsCharged?: number } =
        await response.json();
      if (response.status === 409 && result?.code === "proposal_changed") {
        setDecisionError(t.decisionConflict);
        return;
      }
      if (!response.ok || result.decision?.proposalId !== selectedProposal.proposalId ||
          result.decision.decision !== decision || result.applied !== false ||
          result.approvedForExecution !== false || result.creditsCharged !== 0) {
        throw new Error("Review decision not confirmed");
      }
      confirmedDecisions.current.add(selectedProposal.proposalId);
      setDecisions((current) => ({ ...current, [selectedProposal.proposalId]: decision }));
      setDecisionComment("");
    } catch {
      setDecisionError(t.decisionError);
    } finally {
      decisionInFlight.current = false;
      setDecisionSending(false);
    }
  }
  const severity = (item: Finding) => ar ? severityAr[item.severity] : item.severity;
  const tone = (item: Finding) => item.severity === "critical" || item.severity === "high" ? "bad" as const : "warn" as const;

  return (
    <AppShell
      title={t.title}
      description={t.description}
      siteLabel={targetName || t.scope}
      action={<span className="inline-flex items-center gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-900"><LockKeyhole className="size-4" />{t.locked}</span>}
    >
      <div className="mb-6 flex items-start gap-3 rounded-2xl border border-blue-200 bg-blue-50 p-4 text-sm leading-6 text-blue-950">
        <ShieldCheck className="mt-1 size-5 shrink-0 text-blue-600" />
        <p><strong>{t.beta}.</strong> {t.notice}</p>
      </div>
      {!hasWebsiteAudit ? (
        <Card className="rounded-3xl border-slate-200 bg-white">
          <CardContent className="p-8 text-center">
            <FileSearch className="mx-auto size-10 text-blue-600" />
            <h2 className="mt-5 text-xl font-extrabold">{selectedAuditUnavailable ? t.unavailable : t.missing}</h2>
            <p className="mx-auto mt-3 max-w-xl text-sm leading-7 text-slate-600">{selectedAuditUnavailable ? t.unavailableText : t.missingText}</p>
            <Button asChild className="mt-6 rounded-xl bg-blue-600"><Link href={selectedAuditUnavailable ? "/dashboard" : ar ? "/ar" : "/"}>{selectedAuditUnavailable ? t.dashboard : t.start}<ArrowRight className="size-4" /></Link></Button>
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-5">
            <div>
              <p className="text-xs font-bold uppercase tracking-wider text-slate-500">{t.scope}</p>
              <h2 className="mt-1 text-lg font-extrabold" dir="auto">{targetName || t.scope}</h2>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" className="rounded-xl"><Link href={reportHref}>{t.report}<ArrowRight className="size-4" /></Link></Button>
              {scanId && requested.length > 0 && (
                <Button asChild variant="outline" className="rounded-xl">
                  <a href={`/api/fix-reviews/export?scan=${encodeURIComponent(scanId)}`} download aria-describedby="fix-evidence-export-notice">
                    {t.exportEvidence}
                  </a>
                </Button>
              )}
            </div>
            {scanId && requested.length > 0 && (
              <p id="fix-evidence-export-notice" className="w-full text-xs leading-5 text-slate-600">{t.exportNotice}</p>
            )}
          </div>
          {unresolved.length === 0 ? (
            <Card className="rounded-3xl border-slate-200 bg-white">
              <CardContent className="p-8 text-center">
                <CheckCircle2 className="mx-auto size-10 text-emerald-600" />
                <h2 className="mt-4 text-xl font-extrabold">{t.clear}</h2>
                <p className="mt-3 text-sm text-slate-500">{t.clearText}</p>
              </CardContent>
            </Card>
          ) : (
            <>
              <h2 className="text-xl font-extrabold">{t.issues} ({unresolved.length})</h2>
              <div className="my-5 flex flex-wrap gap-2" role="group" aria-label={t.issues}>
                {(["all", "critical", "high", "other"] as const).map((key) => (
                  <Button key={key} type="button" variant={filter === key ? "default" : "outline"}
                    aria-pressed={filter === key} onClick={() => setFilter(key)} className="rounded-xl">
                    {t[key]} ({groups[key].length})
                  </Button>
                ))}
              </div>
              {groups[filter].length === 0 ? (
                <p className="rounded-2xl border border-slate-200 bg-white p-6 text-sm text-slate-600">{t.notFound}</p>
              ) : (
                <div className="space-y-3">
                  {groups[filter].map((item) => (
                    <Card key={item.id} className="rounded-2xl border-slate-200 bg-white py-0 shadow-none">
                      <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-extrabold" dir="auto">{item.title}</h3>
                            <StatusPill tone={tone(item)}>{severity(item)}</StatusPill>
                            {requested.includes(item.id) && <StatusPill tone="good">{t.reviewRequested}</StatusPill>}
                          </div>
                          <p className="mt-2 line-clamp-2 text-sm leading-6 text-slate-600" dir="auto">{item.explanation}</p>
                          <p className="mt-3 text-xs font-semibold text-slate-500">{item.category}</p>
                        </div>
                        <Button variant="outline" className="shrink-0 rounded-xl" disabled={decisionSending || requesting} onClick={() => { if (!decisionInFlight.current && !reviewInFlight.current) openEvidence(item.id); }}>
                          <Eye className="size-4" />{t.view}
                        </Button>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              )}
            </>
          )}
        </>
      )}
      <section className="mt-8 rounded-2xl border border-slate-200 bg-[#07111f] p-6 text-white">
        <h2 className="font-extrabold">{t.noCharge}</h2>
        <p className="mt-3 text-sm leading-7 text-slate-300">{t.noChargeNote}</p>
        <Button asChild className="mt-5 rounded-xl bg-white text-[#07111f] hover:bg-slate-100">
          <Link href="/contact?product=fix-credits">{t.contact}<ArrowRight className="size-4" /></Link>
        </Button>
      </section>
      <Dialog open={Boolean(selected)} onOpenChange={(open) => {
        if (!open && !decisionInFlight.current && !reviewInFlight.current) {
          currentSelection.current = null;
          setSelected(null);
          setRequestError("");
          setDecisionComment("");
          setDecisionError("");
        }
      }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto rounded-3xl sm:max-w-2xl">
          {selected && (
            <>
              <DialogHeader>
                <StatusPill tone={tone(selected)}>{severity(selected)}</StatusPill>
                <DialogTitle dir="auto" className="mt-3 text-xl font-extrabold">{selected.title}</DialogTitle>
                <DialogDescription>{t.status}: {selected.status} · {selected.category}</DialogDescription>
              </DialogHeader>
              <section>
                <h3 className="text-sm font-extrabold">{t.explanation}</h3>
                <p className="mt-2 whitespace-pre-wrap text-sm leading-7 text-slate-700" dir="auto">{selected.explanation}</p>
              </section>
              <section className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <h3 className="text-sm font-extrabold">{t.evidence}</h3>
                <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-7 text-slate-700" dir="auto">{selected.evidence || t.noEvidence}</p>
              </section>
              <section>
                <h3 className="text-sm font-extrabold">{t.source}</h3>
                {source ? <a href={source} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex max-w-full items-center gap-2 break-all text-sm font-semibold text-blue-700 underline">{source}<ExternalLink className="size-4 shrink-0" /></a> : <p className="mt-2 text-sm text-slate-500">{t.noSource}</p>}
              </section>
              {selectedProposal && (
                <section className="space-y-3 rounded-2xl border border-blue-200 bg-blue-50/50 p-4">
                  <h3 className="font-extrabold">{t.proposal} · v{selectedProposal.proposalVersion}</h3>
                  <p className="text-xs font-semibold leading-6 text-blue-900">{t.proposalNotice}</p>
                  <div><h4 className="text-xs font-bold">{t.proposalScope}</h4><p className="mt-1 whitespace-pre-wrap break-words text-sm" dir="auto">{selectedProposal.scope}</p></div>
                  <p className="whitespace-pre-wrap break-words rounded-xl bg-white p-3 text-sm leading-7" dir="auto">{selectedProposal.proposedText}</p>
                  <div><h4 className="text-xs font-bold">{t.proposalReason}</h4><p className="mt-1 whitespace-pre-wrap break-words text-sm" dir="auto">{selectedProposal.rationale}</p></div>
                  <div><h4 className="text-xs font-bold">{t.proposalRollback}</h4><p className="mt-1 whitespace-pre-wrap break-words text-sm" dir="auto">{selectedProposal.rollbackPlan}</p></div>
                  {selectedDecision ? (
                    <p role="status" className="rounded-xl bg-white p-3 text-sm font-bold text-blue-900">
                      {selectedDecision === "accepted_for_planning" ? t.decisionAccepted : t.decisionChanges}
                      <span className="mt-1 block text-xs font-normal">{t.decisionSuccess}</span>
                    </p>
                  ) : (
                    <div className="space-y-3 rounded-xl border border-blue-200 bg-white p-3">
                      <p className="text-xs font-bold text-slate-700">{t.decisionInstructions}</p>
                      <textarea aria-label={t.decisionCommentLabel} value={decisionComment} disabled={decisionSending} onChange={(event) => {
                        if (!decisionInFlight.current && currentSelection.current === selected) setDecisionComment(event.target.value);
                      }}
                        maxLength={800} placeholder={t.decisionNote} dir="auto"
                        className="min-h-20 w-full rounded-xl border border-slate-200 p-3 text-sm" />
                      {decisionError && <p role="alert" className="text-xs font-bold text-red-700">{decisionError}</p>}
                      <div className="flex flex-wrap gap-2">
                        <Button type="button" disabled={decisionSending || requesting} onClick={() => void decideOnDraft("accepted_for_planning")}
                          className="rounded-xl bg-blue-600">{decisionSending ? t.decisionPending : t.acceptDraft}</Button>
                        <Button type="button" variant="outline" disabled={decisionSending || requesting || decisionComment.trim().length < 10}
                          onClick={() => void decideOnDraft("changes_requested")}
                          className="rounded-xl">{t.changeDraft}</Button>
                      </div>
                    </div>
                  )}
                </section>
              )}
              <FixProposalHistory
                entries={proposalHistory.filter((entry) => entry.findingId === selected.id)}
                locale={ar ? "ar" : "en"}
              />
              <p className="text-xs leading-6 text-slate-500">{t.reviewNote}</p>
              {requestError && <p role="alert" className="text-sm font-semibold text-red-700">{requestError}</p>}
              <DialogFooter>
                <Button type="button" disabled={requesting || decisionSending || requested.includes(selected.id)}
                  className="rounded-xl bg-blue-600" onClick={() => void sendReviewRequest()}>
                  {requested.includes(selected.id) ? t.reviewRequested : requesting ? t.reviewPending : t.reviewRequest}
                </Button>
                <Button asChild variant="outline" className="rounded-xl"><Link href={reportHref}>{t.report}<ArrowRight className="size-4" /></Link></Button>
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </AppShell>
  );
}
