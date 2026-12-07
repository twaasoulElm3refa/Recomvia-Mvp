"use client";
import { useState } from "react";
import { planById } from "@/lib/plans";
import type { ReportEntitlement } from "@/lib/report-entitlements";
import { NavigationLink as Link } from "@/app/components/navigation-link";
import { AppShell, StatusPill } from "@/app/components/app-shell";
import { Button } from "@/components/ui/button";
import { useSiteLocale } from "@/hooks/use-site-locale";
import type { ReportSummary } from "@/db/product";
import type { MonitoringScheduleSummary } from "@/db/monitoring-controls";
import { MonitoringControls } from "./monitoring-controls";
import { ProjectSlotControls } from "./project-slot-controls";
import type { ProjectSlotSummary } from "@/db/project-slots";

type ScanRow = Pick<
  ReportSummary,
  | "id"
  | "status"
  | "target"
  | "displayName"
  | "createdAt"
  | "readinessScore"
  | "actualVisibilityScore"
>;
export function DashboardContent({
  displayName,
  latest,
  scans,
  entitlement,
  monitoringSchedules,
  projectSlots,
}: {
  displayName: string;
  latest: ReportSummary | null;
  scans: ScanRow[];
  entitlement: ReportEntitlement;
  monitoringSchedules: MonitoringScheduleSummary[];
  projectSlots: ProjectSlotSummary[];
}) {
  const ar = useSiteLocale() === "ar";
  const [project, setProject] = useState("");
  const plan = planById(entitlement.planId || "free")!;
  // A person, brand and topic can have the same name. Keep their history
  // filters separate without exposing additional private report fields.
  const projectNames = new Map(scans.flatMap((scan) => {
    const name = scan.target?.name || scan.displayName;
    const kind = scan.target?.kind || "website";
    return name ? [[JSON.stringify([kind, name]), { name, kind }] as const] : [];
  }));
  // A refreshed history may no longer include the selected target.
  const selectedProject = projectNames.has(project) ? project : "";
  const visibleScans = selectedProject ? scans.filter((scan) =>
    JSON.stringify([scan.target?.kind || "website", scan.target?.name || scan.displayName]) === selectedProject) : scans;
  const t = (en: string, arabic: string) => (ar ? arabic : en);
  const kinds = {
    website: t("Website", "موقع"),
    person: t("Personal brand", "علامة شخصية"),
    brand: t("Brand", "علامة"),
    topic: t("Topic", "موضوع"),
  };
  return (
    <AppShell
      title={t("Visibility workspace", "مساحة الظهور")}
      description={t(
        "Your websites, personal brands and topic explorations in one place.",
        "مواقعك وعلاماتك الشخصية واستكشاف الموضوعات في مكان واحد.",
      )}
      workspaceLabel={displayName}
      userInitial={displayName}
      siteLabel={
        latest?.target?.name ||
        latest?.displayName ||
        t("Start an analysis", "ابدأ تحليلًا")
      }
      action={
        <Button asChild className="rounded-xl bg-blue-600">
          <Link href={ar ? "/ar" : "/"}>{t("New analysis", "تحليل جديد")}</Link>
        </Button>
      }
    >
      <section className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-blue-200 bg-blue-50 p-5">
        <div><p className="font-extrabold">{t("Monthly access", "الوصول الشهري")}: {plan.name[ar ? "ar" : "en"]}</p><p className="mt-2 text-sm leading-7 text-slate-600">{entitlement.canMonitor ? t(`${entitlement.projectLimit} active project${entitlement.projectLimit > 1 ? "s" : ""}. Fix Credits are purchased separately.`, `${entitlement.projectLimit} من المشروعات النشطة. تُشترى نقاط الإصلاح منفصلة.`) : t("One free analysis. Starter unlocks one initial report; monthly plans add deeper analysis and monitoring.", "تحليل مجاني واحد. تفتح Starter تقريرًا أوليًا واحدًا، وتضيف الباقات الشهرية التحليل الأعمق والمتابعة.")}</p></div>
        <Button asChild variant="outline" className="rounded-xl bg-white"><Link href={entitlement.canUseFixCredits ? "/fix-center" : ar ? "/ar/pricing" : "/pricing"}>{entitlement.canUseFixCredits ? t("Fix Center & credits", "مركز الإصلاح والنقاط") : t("Compare plans", "مقارنة الباقات")}</Link></Button>
      </section>
      {latest ? (
        <div className="grid gap-5 md:grid-cols-3">
          {[
            [
              t("Latest target", "آخر تحليل"),
              latest.target?.name || latest.displayName,
              kinds[latest.target?.kind || "website"],
            ],
            [
              latest.methodologyVersion.startsWith("entity-")
                ? t("Sample mention rate", "نسبة الذكر في العينة")
                : t("Legacy visibility index", "مؤشر الظهور السابق"),
              latest.target?.kind === "topic"
                ? "—"
                : latest.actualVisibilityScore == null
                  ? "—"
                  : `${latest.actualVisibilityScore}${latest.methodologyVersion.startsWith("entity-") ? "%" : "/100"}`,
              latest.target?.kind === "topic"
                ? t(
                    "Topic exploration has no brand score",
                    "استكشاف الموضوع دون درجة علامة",
                  )
                : t(
                    "Open the report for sample size and evidence",
                    "افتح التقرير لحجم العينة والأدلة",
                  ),
            ],
            [
              t("Website readiness", "جاهزية الموقع"),
              latest.readinessScore == null
                ? t("N/A", "غير منطبق")
                : `${latest.readinessScore}/100`,
              t(
                "Separate from observed visibility",
                "مستقلة عن الظهور المرصود",
              ),
            ],
          ].map(([label, value, note]) => (
            <div
              key={label}
              className="rounded-3xl border border-slate-200 bg-white p-6"
            >
              <p className="text-sm text-slate-500">{label}</p>
              <p className="mt-5 break-words text-3xl font-extrabold">
                {value}
              </p>
              <p className="mt-3 text-xs leading-6 text-slate-500">{note}</p>
            </div>
          ))}
        </div>
      ) : (
        <div className="rounded-3xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <h2 className="text-xl font-extrabold">
            {t(
              "Start with a URL, name, brand or topic",
              "ابدأ برابط أو اسم أو علامة أو موضوع",
            )}
          </h2>
          <p className="mt-3 text-sm text-slate-500">
            {t(
              "Your completed analyses and evidence will appear here.",
              "ستظهر تحليلاتك المكتملة وأدلتها هنا.",
            )}
          </p>
        </div>
      )}
      {latest && (
        <Button asChild className="mt-5 rounded-xl bg-[#07111f]">
          <Link href={`/report?scan=${encodeURIComponent(latest.id)}`}>
            {t(
              "Open the latest report & recommendations",
              "افتح أحدث تقرير وتوصياته",
            )}
          </Link>
        </Button>
      )}
      <ProjectSlotControls initialProjects={projectSlots} projectLimit={entitlement.projectLimit} canMonitor={entitlement.canMonitor} />
      <MonitoringControls initialSchedules={monitoringSchedules} canMonitor={entitlement.canMonitor} />
      <section className="mt-8 rounded-3xl border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-extrabold">
          {t("Recent analyses", "التحليلات الأخيرة")}
        </h2>
        {(projectNames.size > 1 || selectedProject) && <label className="mt-4 block text-sm font-semibold">{t("Filter by project", "تصفية حسب المشروع")}<select className="mt-2 block w-full rounded-xl border border-slate-200 bg-white p-3 sm:max-w-sm" value={selectedProject} onChange={(event) => setProject(event.target.value)}><option value="">{t("All projects", "جميع المشروعات")}</option>{[...projectNames].map(([key, { name, kind }]) => <option key={key} value={key}>{name} · {kinds[kind]}</option>)}</select></label>}
        <p role="status" className="mt-3 text-xs leading-6 text-slate-600">
          {t(`Showing ${visibleScans.length} of ${scans.length} loaded recent analyses`, `عرض ${visibleScans.length} من ${scans.length} تحليلًا حديثًا محمّلًا`)}
        </p>
        <p className="text-xs leading-6 text-slate-500">
          {t("The project filter applies only to the recent analyses shown here, not the entire history.", "تطبق تصفية المشروعات على التحليلات الأخيرة المعروضة هنا فقط، وليس على السجل الكامل.")}
        </p>
        {scans.length === 0 && (
          <p className="mt-5 rounded-xl border border-dashed border-slate-200 p-4 text-sm text-slate-600">
            {t("No recent analyses to display.", "لا توجد تحليلات حديثة لعرضها.")}
          </p>
        )}
        <div className="mt-5 space-y-3">
          {visibleScans.map((scan) => (
            <Link
              key={scan.id}
              href={
                scan.status === "awaiting_identity"
                  ? `${ar ? "/ar" : "/"}?resume=${encodeURIComponent(scan.id)}`
                  : `/report?scan=${encodeURIComponent(scan.id)}`
              }
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 p-4 hover:border-blue-300"
            >
              <div>
                <p className="font-bold">
                  {scan.target?.name || scan.displayName}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {scan.createdAt} UTC · {kinds[scan.target?.kind || "website"]}
                </p>
              </div>
              <StatusPill tone={scan.status === "completed" ? "good" : "warn"}>
                {scan.status === "completed"
                  ? t("Completed", "مكتمل")
                  : scan.status === "awaiting_identity"
                    ? t("Confirm identity", "تأكيد الهوية")
                    : scan.status === "needs_clarification"
                      ? t("Clarification needed", "يحتاج توضيحًا")
                      : scan.status === "failed"
                        ? t("Incomplete", "غير مكتمل")
                        : t("Running", "قيد التنفيذ")}
              </StatusPill>
            </Link>
          ))}
        </div>
      </section>
    </AppShell>
  );
}
