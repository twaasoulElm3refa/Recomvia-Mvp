import { FIX_CREDITS_CAPABILITY, isSubscriptionPlan, planById, type PlanId, type ReportLevel } from "./plans";

export type SubscriptionRecord = { plan: string; status: string; currentPeriodEnd: string | null; updatedAt?: string; id?: string };
export type ReportEntitlement = {
  canViewFullReport: boolean;
  canViewStarterReport: boolean;
  canViewAdvancedReport: boolean;
  canUseFixCredits: boolean;
  canMonitor: boolean;
  reportLevel: ReportLevel;
  projectLimit: number;
  planId: PlanId | null;
};
export const FREE_REPORT_ENTITLEMENT: ReportEntitlement = {
  canViewFullReport: false, canViewStarterReport: false, canViewAdvancedReport: false,
  canUseFixCredits: false, canMonitor: false, reportLevel: "summary", projectLimit: 1, planId: null,
};
const ACTIVE_STATUSES = new Set(["active", "trialing"]);
export function isSubscriptionActive(subscription: SubscriptionRecord, now = new Date()) {
  if (!ACTIVE_STATUSES.has(subscription.status.trim().toLowerCase())) return false;
  if (subscription.currentPeriodEnd === null) return true;
  // SQLite CURRENT_TIMESTAMP is UTC but has no explicit zone.
  const raw = subscription.currentPeriodEnd;
  const timestamp = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(raw) ? raw.replace(" ", "T") + "Z" : raw;
  // Date.parse can silently roll impossible calendar dates into the next month.
  // Only unambiguous ISO dates or zoned timestamps may grant report access.
  const parts = /^(\d{4})-(\d{2})-(\d{2})(?:T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.exec(timestamp);
  if (!parts) return false;
  const [, year, month, day] = parts;
  const calendar = new Date(year + "-" + month + "-" + day + "T00:00:00Z");
  if (!Number.isFinite(calendar.getTime()) || calendar.toISOString().slice(0, 10) !== year + "-" + month + "-" + day) return false;
  const periodEnd = Date.parse(timestamp);
  return Number.isFinite(periodEnd) && periodEnd > now.getTime();
}

/** hasPaidStarter must come from an owner- and scan-scoped verified purchase,
 * never a request parameter or the browser's checkout return URL. */
export function resolveReportEntitlement(subscriptions: readonly SubscriptionRecord[], now = new Date(), hasPaidStarter = false): ReportEntitlement {
  // DB callers supply update order (updated_at, id). For legacy callers
  // without timestamps, use a deterministic price tie-breaker.
  const plan = [...subscriptions]
    .filter((subscription) => isSubscriptionActive(subscription, now))
    .filter((subscription) => isSubscriptionPlan(planById(subscription.plan)))
    .sort((a, b) => {
      if (a.updatedAt && b.updatedAt && a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
      if (a.id && b.id && a.id !== b.id) return b.id.localeCompare(a.id);
      return (planById(b.plan)?.price.amountCents ?? 0) - (planById(a.plan)?.price.amountCents ?? 0);
    })
    .map((subscription) => planById(subscription.plan))
    .filter(isSubscriptionPlan)[0];
  if (plan) return {
    canViewFullReport: true, canViewStarterReport: true,
    canViewAdvancedReport: plan.reportLevel === "advanced",
    canUseFixCredits: plan.capabilities.includes(FIX_CREDITS_CAPABILITY),
    canMonitor: true, reportLevel: plan.reportLevel, projectLimit: plan.projectLimit, planId: plan.id,
  };
  return hasPaidStarter
    ? { ...FREE_REPORT_ENTITLEMENT, canViewStarterReport: true, reportLevel: "starter", planId: "starter" }
    : { ...FREE_REPORT_ENTITLEMENT };
}
export function canViewFullReport(subscriptions: readonly SubscriptionRecord[], now = new Date()) {
  return resolveReportEntitlement(subscriptions, now).canViewFullReport;
}
