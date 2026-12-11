import type { AnalysisPolicy } from "./analysis-policy";
import { safeSourceUrl, type AnalysisTarget } from "./analysis-target";
import { hasCompleteMeasurementCoverage, isObservedSearchRun, matchesMeasurementPrompt, type IntentPrompt, type VisibilityEngineRun } from "./ai-visibility";
import type { PageEvidence } from "./plan-analysis";

export type ActionItem = { priority: "high" | "medium"; title: { en: string; ar: string }; instruction: { en: string; ar: string }; evidenceUrls: string[]; runIds: string[] };
export type RateSummary = { observed: number; attempted: number; mentions: number | null; recommendations: number | null; mentionRate: number | null; citationRate: number | null };
export type AnalysisInsights = {
  version: string; level: "initial" | "detailed" | "advanced"; basisKey: string;
  scope: { models: string[]; questions: number; requestedPages: number; auditedPages: number; coverageComplete: boolean; missingCostRuns: number; recordedProviderCostMicros: number };
  byEngine: Array<RateSummary & { model: string; surfaces: string[] }>;
  competitors: Array<{ name: string; observedRuns: number; runIds: string[] }>;
  sources: Array<{ domain: string; urls: string[]; observedRuns: number; runIds: string[]; owned: boolean }>;
  pages: Array<Omit<PageEvidence, "pageText">>;
  actionPlan: ActionItem[];
  advanced: null | {
    byIntent: Array<RateSummary & { intent: string }>;
    agreement: Array<{ promptId: string; question: string; mentionedBy: string[]; absentFrom: string[]; unavailable: string[] }>;
    citationOpportunities: Array<{ promptId: string; question: string; urls: string[]; runIds: string[] }>;
    contentGaps: Array<{ code: string; question: string; evidenceUrls: string[]; runIds: string[] }>;
  };
  history: Array<{ scanId: string; at: string; score: number | null; comparable: boolean }>;
  change: { previousScanId: string; percentagePoints: number } | null;
};
const unique = <T>(items: T[]) => [...new Set(items)];
const observed = isObservedSearchRun;
const eligible = (run: VisibilityEngineRun) => !["identity", "topic", "entity_resolution"].includes(run.intent);
// Persisted or adapter-supplied citations must still be valid public web links.
// Retain the original valid URL for evidence, rather than inventing one from a label.
function citationUrls(run: VisibilityEngineRun): string[] {
  return run.citations.map((citation) => citation.url).filter(
    (url) => typeof url === "string" && /^https?:\/\//i.test(url) && Boolean(safeSourceUrl(url)),
  );
}
function rates(runs: VisibilityEngineRun[], topic: boolean): RateSummary {
  const sample = runs.filter((run) => observed(run) && (topic || eligible(run)));
  return { observed: sample.length, attempted: runs.filter((run) => topic || eligible(run)).length,
    mentions: topic ? null : sample.filter((run) => run.analysis.brandVisible).length,
    recommendations: topic ? null : sample.filter((run) => run.analysis.recommendationStatus === "recommended").length,
    mentionRate: topic || !sample.length ? null : Math.round(100 * sample.filter((run) => run.analysis.brandVisible).length / sample.length),
    citationRate: sample.length ? Math.round(100 * sample.filter((run) => citationUrls(run).length > 0).length / sample.length) : null };
}
function domain(url: string) {
  try {
    // A fully qualified DNS name ending in a root dot identifies the same host.
    // Group its citations with the undotted host before checking ownership.
    return new URL(url).hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
  } catch { return ""; }
}
const fixes: Record<string, [string, string]> = {
  page_access: ["Restore a successful HTML response and verify access without a login.", "استعد استجابة HTML ناجحة وتحقق من إتاحتها دون تسجيل دخول."],
  title: ["Write a specific page title that describes its actual subject.", "اكتب عنوانًا محددًا يصف موضوع الصفحة الفعلي."],
  meta_description: ["Add an accurate summary of the page and its offering.", "أضف وصفًا دقيقًا للصفحة وما تقدمه."],
  canonical: ["Declare the preferred canonical URL after reviewing duplicates.", "حدد الرابط الأساسي للصفحة بعد مراجعة النسخ المكررة."],
  organization_entity: ["Add accurate entity markup that matches visible facts; use a suitable entity type.", "أضف بيانات كيان صحيحة توافق المعلومات الظاهرة مع اختيار نوع الكيان المناسب."],
  answer_structure: ["Add visible questions with concise, factual answers where relevant; structured data must match the content.", "أضف أسئلة ظاهرة بإجابات مختصرة وموثقة عند ملاءمتها؛ يجب أن توافق البيانات المنظمة المحتوى."],
  content_depth: ["Add verifiable details, examples and service scope that directly answer buyer questions.", "أضف تفاصيل قابلة للتحقق وأمثلة ونطاق الخدمة بما يجيب مباشرة عن أسئلة العميل."],
};

export async function buildAnalysisInsights(input: {
  target: AnalysisTarget; policy: AnalysisPolicy; models: string[]; prompts: IntentPrompt[];
  runs: VisibilityEngineRun[]; pages: PageEvidence[];
}): Promise<AnalysisInsights> {
  const { target, policy, models, prompts, runs, pages } = input;
  const topic = target.kind === "topic", ownDomain = domain(target.websiteUrl || "");
  // Evidence must agree with the configured measurement slots, just like
  // the per-engine and agreement summaries. Preserve all runs for accounting.
  const unambiguous = models.flatMap((model) => prompts.flatMap((prompt) => {
    const matching = runs.filter((run) => run.model === model && run.promptId === prompt.id);
    return matching.length === 1 && matchesMeasurementPrompt(matching[0], prompt) ? matching : [];
  }));
  const successful = unambiguous.filter(observed);
  const measured = successful.filter((run) => topic || eligible(run));
  const sourceMap = new Map<string, { urls: string[]; runIds: string[] }>();
  for (const run of successful) for (const url of citationUrls(run)) {
    const host = domain(url); if (!host) continue;
    const entry = sourceMap.get(host) || { urls: [], runIds: [] };
    entry.urls.push(url); entry.runIds.push(run.id); sourceMap.set(host, entry);
  }
  const competitorMap = new Map<string, { name: string; runIds: string[] }>();
  for (const run of measured) for (const name of run.analysis.competitorsMentioned) {
    const key = name.normalize("NFKC").toLowerCase();
    const entry = competitorMap.get(key) || { name, runIds: [] };
    entry.runIds.push(run.id); competitorMap.set(key, entry);
  }
  const severity = { critical: 0, high: 1, medium: 2, low: 3 };
  const findings = pages.flatMap((page) => page.findings).filter((finding) => finding.status !== "pass")
    .sort((a, b) => severity[a.severity] - severity[b.severity]);
  const grouped = new Map<string, typeof findings>();
  for (const finding of findings) grouped.set(finding.code, [...(grouped.get(finding.code) || []), finding]);
  const actionPlan: ActionItem[] = [...grouped.values()].map((items) => {
    const finding = items[0], advice = fixes[finding.code];
    return { priority: severity[finding.severity] <= 1 ? "high" : "medium", title: { en: finding.title, ar: advice ? advice[1] : "مراجعة ملاحظة فنية موثقة" },
      instruction: { en: advice?.[0] || `Review the evidence for ${finding.code} and validate the change on the affected pages.`, ar: advice?.[1] || `راجع دليل الفحص ${finding.code} وتحقق من التعديل في الصفحات المتأثرة.` },
      evidenceUrls: unique(items.map((item) => item.sourceUrl)), runIds: [] };
  });
  const citationOpportunities = prompts.filter((prompt) => topic || !["identity", "entity_resolution"].includes(prompt.intent)).flatMap((prompt) => {
    const sample = measured.filter((run) => run.promptId === prompt.id);
    const cited = sample.map((run) => ({ id: run.id, urls: citationUrls(run) }));
    const urls = unique(cited.flatMap((run) => run.urls));
    if (!ownDomain || !urls.length || urls.some((url) => domain(url) === ownDomain || domain(url).endsWith(`.${ownDomain}`))) return [];
    const evidenceUrls = urls.slice(0, 12);
    const displayed = new Set(evidenceUrls);
    // Link only observations that contributed at least one displayed source.
    const runIds = unique(cited.filter((run) => run.urls.some((url) => displayed.has(url))).map((run) => run.id));
    return [{ promptId: prompt.id, question: prompt.question, urls: evidenceUrls, runIds }];
  });
  if (citationOpportunities.length) {
    const evidenceUrls = unique(citationOpportunities.flatMap((item) => item.urls)).slice(0, 12);
    const displayed = new Set(evidenceUrls);
    // The aggregate action has its own evidence cap across questions.
    // Keep only runs that contributed a source still visible at this level.
    const runIds = unique(citationOpportunities.flatMap((item) => {
      const visible = new Set(item.urls.filter((url) => displayed.has(url)));
      return item.runIds.filter((id) => measured.some((run) =>
        run.id === id && run.promptId === item.promptId && citationUrls(run).some((url) => visible.has(url)),
      ));
    }));
    actionPlan.push({ priority: "medium", title: { en: "Review cited sources for missing first-party evidence", ar: "راجع المصادر المستشهد بها وفرص إضافة أدلة أصلية" }, instruction: { en: "Compare the cited answers with your audited pages. Add relevant verifiable information where it is missing; this observation does not prove that content is absent from the whole site or guarantee a citation.", ar: "قارن الإجابات والمصادر بصفحاتك المفحوصة وأضف المعلومات الموثقة المناسبة عند نقصها؛ غياب الاستشهاد في العينة لا يثبت نقص الموقع كاملًا ولا يضمن الاستشهاد بعد التعديل." }, evidenceUrls, runIds });
  }
  const unmentioned = measured.filter((run) => !run.analysis.brandVisible);
  if (!topic && unmentioned.length) actionPlan.push({ priority: "medium", title: { en: "Review questions where the brand was absent", ar: "راجع الأسئلة التي لم تظهر فيها العلامة" }, instruction: { en: "Review the actual answers and named alternatives, then compare your positioning and supporting evidence. Absence in this sample is not proof of a ranking penalty.", ar: "راجع الإجابات الفعلية والبدائل المذكورة ثم قارن تعريفك وأدلتك الداعمة. الغياب في هذه العينة لا يثبت وجود عقوبة ترتيب." }, evidenceUrls: unique(unmentioned.flatMap(citationUrls)).slice(0, 12), runIds: unmentioned.map((run) => run.id) });
  // A change in the matching identity or question metadata changes what
  // the measurement means, even when the question text remains identical.
  // Version the basis so older, less specific fingerprints cannot produce
  // misleading deltas; their reports remain available as historical evidence.
  const basis = JSON.stringify([
    "comparison-basis-v2", policy.version, models,
    target.kind, target.name, target.websiteUrl, target.aliases,
    target.language, target.country,
    prompts.map((prompt) => [prompt.id, prompt.intent, prompt.question, prompt.language, prompt.country]),
  ]);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(basis));
  const basisKey = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  const advanced = policy.plan === "growth" || policy.plan === "pro";
  return {
    version: "evidence-insights-v1", level: advanced ? "advanced" : policy.plan === "free" ? "initial" : "detailed", basisKey,
    scope: { models, questions: prompts.length, requestedPages: target.websiteUrl ? policy.pageLimit : 0, auditedPages: pages.filter((page) => !page.error).length,
      coverageComplete: hasCompleteMeasurementCoverage(models, prompts, runs),
      // Match ledger accounting: planned observations skipped by the budget or model circuit never called the provider.
      missingCostRuns: runs.filter((run) => run.estimatedCostMicros === null && !["budget_exhausted", "model_rate_limited", "model_unavailable"].includes(run.error?.code || "")).length,
      recordedProviderCostMicros: runs.reduce((total, run) => total + (run.estimatedCostMicros ?? 0), 0) },
    byEngine: models.map((model) => {
      const sample = prompts.flatMap((prompt) => {
        const matching = runs.filter((run) => run.model === model && run.promptId === prompt.id);
        return matching.length === 1 && matchesMeasurementPrompt(matching[0], prompt) ? matching : [];
      });
      // Ambiguous or missing slots are unavailable, not extra observations.
      const attempted = prompts.filter((prompt) => topic || !["identity", "topic", "entity_resolution"].includes(prompt.intent)).length;
      return { model, surfaces: unique(sample.map((run) => run.surfaceType)), ...rates(sample, topic), attempted };
    }),
    competitors: [...competitorMap.values()].map((entry) => ({ name: entry.name, observedRuns: unique(entry.runIds).length, runIds: unique(entry.runIds) })).sort((a, b) => b.observedRuns - a.observedRuns).slice(0, policy.competitorLimit),
    sources: [...sourceMap.entries()].map(([host, value]) => ({ domain: host, urls: unique(value.urls).slice(0, 12), runIds: unique(value.runIds), observedRuns: unique(value.runIds).length, owned: Boolean(ownDomain && (host === ownDomain || host.endsWith(`.${ownDomain}`))) })).sort((a, b) => b.observedRuns - a.observedRuns).slice(0, advanced ? 30 : 10),
    pages: pages.map(({ pageText: _text, ...page }) => { void _text; return page; }),
    actionPlan: actionPlan.slice(0, advanced ? 16 : policy.plan === "free" ? 3 : 8),
    advanced: advanced ? { byIntent: unique(prompts.map((prompt) => prompt.intent)).map((intent) => {
      const planned = prompts.filter((prompt) => prompt.intent === intent);
      const sample = unambiguous.filter((run) => run.intent === intent && planned.some((prompt) => prompt.id === run.promptId));
      const includeAll = topic || intent === "identity";
      // Report planned slots even when no valid observation was returned.
      const attempted = includeAll || !["topic", "entity_resolution"].includes(intent) ? planned.length * models.length : 0;
      return { intent, ...rates(sample, includeAll), attempted };
    }),
      agreement: topic ? [] : prompts.filter((prompt) => !["identity", "entity_resolution"].includes(prompt.intent)).map((prompt) => {
        const row = { promptId: prompt.id, question: prompt.question, mentionedBy: [] as string[], absentFrom: [] as string[], unavailable: [] as string[] };
        for (const model of models) {
          const matching = runs.filter((run) => run.promptId === prompt.id && run.model === model);
          // Missing or ambiguous observations are not evidence of absence.
          if (matching.length !== 1 || !matchesMeasurementPrompt(matching[0], prompt) || !observed(matching[0])) row.unavailable.push(model);
          else if (matching[0].analysis.brandVisible) row.mentionedBy.push(model);
          else row.absentFrom.push(model);
        }
        return row;
      }), citationOpportunities,
      contentGaps: pages.flatMap((page) => page.findings.filter((finding) => ["answer_structure", "content_depth"].includes(finding.code) && finding.status !== "pass").map((finding) => ({ code: finding.code, question: finding.evidence, evidenceUrls: [finding.sourceUrl], runIds: [] }))),
    } : null,
    history: [], change: null,
  };
}
