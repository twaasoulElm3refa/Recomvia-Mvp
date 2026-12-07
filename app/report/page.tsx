import type { Metadata } from "next";
import { requireAuthenticatedUser } from "@/app/auth";
import { notFound } from "next/navigation";
import { getLatestReportForUser, getReportForUser } from "@/db/product";
import { ReportContent } from "./report-content";
export const dynamic = "force-dynamic";
export const runtime = "edge";
export const metadata: Metadata = {
  title: "Private visibility report",
  robots: { index: false, follow: false },
  // Keep private scan selectors out of Referer headers, including same-origin requests.
  referrer: "origin",
};
export default async function ReportPage({
  searchParams,
}: {
  searchParams: Promise<{ scan?: string | string[] }>;
}) {
  const { scan: scanId } = await searchParams;
  const user = await requireAuthenticatedUser();
  // An explicit but malformed selector must never fall back to the latest report.
  // Bound untrusted query input before any account-scoped database lookup.
  if (scanId !== undefined &&
      (typeof scanId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(scanId))) notFound();
  const report = scanId === undefined
    ? await getLatestReportForUser(user.userId)
    : await getReportForUser(user.userId, scanId);
  // An explicit unavailable or mismatched report is not the empty-account view.
  // Missing and unauthorized selectors receive the same not-found response.
  if (scanId !== undefined && (!report || report.scan.id !== scanId)) notFound();
  // Reset local tab state when navigating to a different report or when
  // access to its conditional insights tab changes after a server refresh.
  const reportKey = report ? JSON.stringify([
    report.scan.id,
    report.entitlement.reportLevel,
    report.entitlement.canViewStarterReport && "engineRuns" in report.scan && Boolean(report.scan.insights),
  ]) : "no-report";
  return <ReportContent key={reportKey} report={report} displayName={user.displayName} />;
}
