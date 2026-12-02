import { getAuthenticatedUser, type AuthUser } from "@/app/auth";
import { getReportForUser } from "@/db/product";
import {
  canExportFixReviewEvidence, listFixProposalHistoryForScan, listFixReviewRequests,
  FIX_REVIEW_READ_LIMIT, FIX_PROPOSAL_HISTORY_READ_LIMIT,
} from "@/db/fix-review";

export const runtime = "edge";
export const dynamic = "force-dynamic";

const noStore = {
  "Cache-Control": "private, no-store, max-age=0",
  "X-Content-Type-Options": "nosniff",
};

function error(status: number, code: string) {
  return Response.json({ code }, { status, headers: noStore });
}

/**
 * Export a bounded, private, read-only evidence pack for one owned scan.
 * This is NOT a backup of the customer website or authorization to deploy.
 */
export async function GET(request: Request) {
  let user: AuthUser | null;
  try {
    user = await getAuthenticatedUser();
  } catch {
    // Fail closed before reading the private scan selector or any evidence.
    return error(503, "temporarily_unavailable");
  }
  if (!user) return error(401, "sign_in");

  // Reject ambiguous scan selectors before any customer report or proposal reads.
  // Even identical repeated parameters are invalid; exports must name one scan.
  const selectors = new URL(request.url).searchParams.getAll("scan");
  if (selectors.length !== 1 || !/^[a-zA-Z0-9_-]{1,100}$/.test(selectors[0])) {
    return error(400, "invalid_scan");
  }
  const scanId = selectors[0];

  try {
    const report = await getReportForUser(user.userId, scanId);
    // Never combine a report returned for a different scan with the requested
    // scan's review history, even if the storage lookup is unexpectedly wrong.
    if (!report || report.scan.id !== scanId || !report.entitlement.canViewFullReport ||
        !report.entitlement.canUseFixCredits ||
        !("findings" in report.scan) ||
        report.scan.status !== "completed" ||
        report.scan.readinessScore === null ||
        !report.scan.siteId) {
      return error(404, "not_found");
    }

    const [reviews, versions] = await Promise.all([
      listFixReviewRequests(user.userId, scanId),
      listFixProposalHistoryForScan(user.userId, scanId),
    ]);
    // The reads above may finish at different times. Do not release any
    // previously loaded evidence or website metadata if access was revoked.
    if (!await canExportFixReviewEvidence(user.userId, scanId, report.scan.siteId)) {
      return error(404, "not_found");
    }
    const ownedFindings = new Map(report.scan.findings.map((finding) => [finding.id, finding]));
    const requested = reviews.filter((review) => ownedFindings.has(review.findingId));
    // A proposal must belong to the SAME finding as its review request.
    // Checking both IDs independently can attach another owned finding's text
    // to the wrong review in an exported evidence pack.
    const reviewFindingIds = new Map(requested.map((review) => [review.id, review.findingId]));
    // Group only matching review/finding pairs once. Re-filtering all proposal
    // versions per review makes large account evidence exports quadratic.
    const historyByReview = new Map<string, typeof versions>();
    for (const entry of versions) {
      const fixId = entry.fixId;
      if (reviewFindingIds.get(fixId) !== entry.findingId) continue;
      const entries = historyByReview.get(fixId);
      if (entries) entries.push(entry);
      else historyByReview.set(fixId, [entry]);
    }

    // Check the raw bounded reads before filtering inconsistent associations.
    // Reaching a cap may mean more rows exist; never claim completeness at it.
    const reviewLimitReached = reviews.length >= FIX_REVIEW_READ_LIMIT;
    const proposalHistoryLimitReached = versions.length >= FIX_PROPOSAL_HISTORY_READ_LIMIT;
    const potentiallyIncomplete = reviewLimitReached || proposalHistoryLimitReached;
    const payload = {
      schemaVersion: 1,
      kind: "recomvia_fix_review_evidence",
      generatedAt: new Date().toISOString(),
      scanId,
      website: report.scan.target?.websiteUrl ?? null,
      executionEnabled: false,
      siteBackupIncluded: false,
      creditsCharged: 0,
      coverage: { reviewLimitReached, proposalHistoryLimitReached, potentiallyIncomplete },
      warning: "Review evidence only. Not an implementation approval, website backup, or rollback execution." +
        (potentiallyIncomplete ? " Read limit reached; this export may omit saved review or proposal history." : ""),
      reviews: requested.map((review) => ({
        reviewId: review.id,
        finding: ownedFindings.get(review.findingId),
        status: review.status,
        createdAt: review.createdAt,
        proposals: (historyByReview.get(review.id) ?? []).map((entry) => ({
            proposalId: entry.proposalId,
            version: entry.version,
            scope: entry.scope,
            proposedText: entry.proposedText,
            rationale: entry.rationale,
            rollbackPlan: entry.rollbackPlan,
            createdAt: entry.createdAt,
            decision: entry.decision,
            decisionComment: entry.decisionComment,
            decisionAt: entry.decisionAt,
          })),
      })),
    };

    return new Response(JSON.stringify(payload, null, 2), {
      status: 200,
      headers: {
        ...noStore,
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="recomvia-fix-review-${scanId}.json"`,
      },
    });
  } catch {
    return error(503, "temporarily_unavailable");
  }
}
