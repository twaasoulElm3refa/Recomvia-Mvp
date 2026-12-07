import type { Metadata } from "next";
import { requireAuthenticatedUser } from "@/app/auth";
import {
  getEntitlementForUser,
  getLatestWebsiteReportForUser,
  getReportForUser,
} from "@/db/product";
import { FixAccessGate } from "./fix-access-gate";
import { listFixReviewRequests, listFixProposalHistoryForScan } from "@/db/fix-review";
import { FixCenterExperience } from "./fix-center-experience";

export const dynamic = "force-dynamic";
export const runtime = "edge";
export const metadata: Metadata = {
  title: "Private Fix Center",
  // Keep private scan selectors out of same-origin and external referrers.
  referrer: "origin",
  robots: { index: false, follow: false },
};

export default async function FixCenterPage({
  searchParams,
}: {
  searchParams: Promise<{ scan?: string | string[] }>;
}) {
  const user = await requireAuthenticatedUser();
  const entitlement = await getEntitlementForUser(user);
  if (!entitlement.canUseFixCredits) return <FixAccessGate />;

  const requested = (await searchParams).scan;
  // Duplicate or malformed selectors must not become an implicit latest-report request.
  const scanId = typeof requested === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(requested)
    ? requested : null;
  const report = requested === undefined
    ? await getLatestWebsiteReportForUser(user.userId)
    : scanId ? await getReportForUser(user.userId, scanId) : null;
  // An explicitly selected report must match the requested scan before loading review history.
  const scan = report?.entitlement.canViewFullReport &&
    report.entitlement.canUseFixCredits &&
    (requested === undefined || report.scan.id === scanId) &&
    "findings" in report.scan &&
    report.scan.status === "completed" &&
    report.scan.readinessScore !== null &&
    Boolean(report.scan.siteId)
      ? report.scan
      : null;

  const [requestedReviews, proposalHistory] = scan
    ? await Promise.all([
        listFixReviewRequests(user.userId, scan.id),
        listFixProposalHistoryForScan(user.userId, scan.id),
      ])
    : [[], []];

  // Scope client-side evidence, draft comments and pending review state to this audit.
  return (
    <FixCenterExperience
      key={scan ? `scan:${scan.id}` : "no-scan"}
      proposalHistory={proposalHistory}
      reviewProposals={requestedReviews.filter((item) => item.proposalVersion !== null).map((item) => ({
        findingId: item.findingId,
        proposalId: item.proposalId!,
        proposalVersion: item.proposalVersion!,
        decision: item.decision,
        decisionComment: item.decisionComment,
        scope: item.scope || "",
        proposedText: item.proposedText || "",
        rationale: item.rationale || "",
        rollbackPlan: item.rollbackPlan || "",
      }))}
      requestedFindingIds={requestedReviews.map((item) => item.findingId)}
      scanId={scan?.id ?? null}
      targetName={scan?.target?.name || scan?.displayName || null}
      hasWebsiteAudit={Boolean(scan)}
      selectedAuditUnavailable={requested !== undefined && !scan}
      findings={scan?.findings.filter((finding) => finding.status !== "pass") ?? []}
    />
  );
}
