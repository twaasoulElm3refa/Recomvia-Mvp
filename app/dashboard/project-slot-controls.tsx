"use client";

import { FormEvent, useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NavigationLink as Link } from "@/app/components/navigation-link";
import { useSiteLocale } from "@/hooks/use-site-locale";
import type { ProjectSlotSummary } from "@/db/project-slots";

// Mirror the server's label validation before sending a request. Check raw
// characters before trimming and measure the NFC-normalized label.
function isValidProjectLabel(value: string) {
  const normalized = value.trim().normalize("NFC");
  return normalized.length >= 2 && normalized.length <= 80 &&
    !/[\uD800-\uDFFF]/u.test(value) &&
    !/[\u0000-\u001f\u007f-\u009f\u061c\u200e-\u200f\u2028-\u202e\u2066-\u2069]/.test(value);
}

export function ProjectSlotControls({
  initialProjects, projectLimit, canMonitor,
}: {
  initialProjects: ProjectSlotSummary[];
  projectLimit: number;
  canMonitor: boolean;
}) {
  const ar = useSiteLocale() === "ar";
  const router = useRouter();
  // Keep optimistic labels only for the server snapshot they were based on.
  // A router refresh may also change monitoring state, quotas or permissions.
  const [optimistic, setOptimistic] = useState<{
    source: ProjectSlotSummary[]; projects: ProjectSlotSummary[];
  } | null>(null);
  const projects = optimistic?.source === initialProjects ? optimistic.projects : initialProjects;
  // Reject callbacks captured before a newer server or optimistic snapshot.
  const current = useRef({ source: initialProjects, projects });
  useLayoutEffect(() => {
    current.current = { source: initialProjects, projects };
  }, [initialProjects, projects]);
  const [editing, setEditing] = useState<{ id: string; expectedName: string } | null>(null);
  const currentEdit = useRef<typeof editing>(null);
  const inFlight = useRef(false);
  const [value, setValue] = useState("");
  const currentValue = useRef("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const count = projects.filter((item) => item.withinPlanLimit).length;
  const validLabel = isValidProjectLabel(value);

  function begin(project: ProjectSlotSummary) {
    if (inFlight.current || current.current.source !== initialProjects ||
        !current.current.projects.includes(project) || !project.canRename) return;
    const edit = { id: project.id, expectedName: project.displayName };
    currentEdit.current = edit;
    setEditing(edit);
    currentValue.current = project.displayName;
    setValue(project.displayName);
    setError("");
  }
  function cancel() {
    if (!editing || currentEdit.current !== editing || inFlight.current) return;
    currentEdit.current = null;
    setEditing(null);
    setError("");
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || currentEdit.current !== editing || inFlight.current ||
        current.current.source !== initialProjects || current.current.projects !== projects) return;
    // A submit captured before the latest input event must not save an older draft.
    if (currentValue.current !== value) return;
    const project = projects.find((item) => item.id === editing.id);
    const requestedName = value.trim();
    // Do not silently rebase a draft onto a label changed by another session.
    if (!project || !project.canRename || project.displayName !== editing.expectedName || !isValidProjectLabel(value)) return;
    // The server normalizes accepted display names to NFC before saving.
    const expectedDisplayName = requestedName.normalize("NFC");
    inFlight.current = true;
    setSaving(true);
    setError("");
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const request = async () => {
        const response = await fetch("/api/projects/rename", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          // Keep private project data on the intended endpoint and omit the page path from referrers.
          redirect: "error",
          referrerPolicy: "origin",
          signal: controller.signal,
          body: JSON.stringify({
            projectId: project.id, expectedName: editing.expectedName, displayName: requestedName,
          }),
        });
        if (controller.signal.aborted) throw new Error("rename_timeout");
        const body: {
          projectId?: string; displayName?: string; projectKeyUnchanged?: boolean;
          quotasReset?: boolean; code?: string;
        } = await response.json();
        return { response, body };
      };
      const timeout = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          controller.abort();
          reject(new Error("rename_timeout"));
        }, 10_000);
      });
      const { response, body } = await Promise.race([request(), timeout]);
      if (!response.ok || body.projectId !== project.id || body.displayName !== expectedDisplayName ||
          body.projectKeyUnchanged !== true || body.quotasReset !== false) {
        throw new Error(body.code || "rename_failed");
      }
      if (current.current.source === initialProjects && current.current.projects === projects) {
        const next = projects.map((item) =>
          item.id === project.id ? { ...item, displayName: expectedDisplayName } : item);
        current.current = { source: initialProjects, projects: next };
        setOptimistic({ source: initialProjects, projects: next });
      }
      currentEdit.current = null;
      setEditing(null);
      router.refresh();
    } catch {
      setError(controller.signal.aborted
        ? (ar ? "انتهت مهلة تأكيد الحفظ. ربما حُفظ الاسم بالفعل؛ حدّث الصفحة قبل إعادة المحاولة."
          : "Save confirmation timed out. The name may already have been saved; refresh before retrying.")
        : (ar ? "تعذّر حفظ الاسم. قد يكون تغيّر في نافذة أخرى؛ حدّث الصفحة وحاول مجددًا."
          : "Could not save the name. It may have changed in another tab; refresh and retry."));
    } finally {
      clearTimeout(deadline);
      inFlight.current = false;
      setSaving(false);
    }
  }

  if (!projects.length && !canMonitor) return null;
  return (
    <section className="mt-8 rounded-3xl border border-slate-200 bg-white p-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-extrabold">{ar ? "المشروعات المسجلة" : "Registered projects"}</h2>
          <p className="mt-2 text-xs leading-6 text-slate-500">
            {ar
              ? "يمكن تعديل الاسم المعروض فقط. لن يتغير محتوى التقرير أو عنوان الموقع أو مواعيد المتابعة أو حصص التحليل."
              : "Only display labels can be changed. Report content, website targets, monitoring and analysis quotas remain unchanged."}
          </p>
        </div>
        <span className="rounded-xl bg-blue-50 px-3 py-2 text-sm font-bold text-blue-800">
          {canMonitor
            ? (ar ? `الخانات المستخدمة في الباقة: ${count} من ${projectLimit}` : `${count} of ${projectLimit} plan slots used`)
            : (ar ? "لا يوجد اشتراك شهري نشط" : "No active monthly subscription")}
        </span>
      </div>
      {!projects.length ? (
        <p className="mt-5 rounded-xl border border-dashed border-slate-200 p-5 text-sm text-slate-600">
          {ar ? "ستظهر المشروعات بعد أول تحليل مؤهل." : "Projects appear after your first eligible analysis."}
        </p>
      ) : (
        <div className="mt-5 space-y-3">
          {projects.map((project) => (
            <div key={project.id} className="rounded-2xl border border-slate-200 p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <p className="break-words font-bold" dir="auto">{project.displayName}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {project.withinPlanLimit
                      ? (ar ? "ضمن حد الباقة" : "Within plan limit")
                      : (ar ? "خارج الخانات النشطة في الباقة الحالية" : "Outside current plan slots")}
                    {" · "}
                    {project.completedScans} {ar ? "فحص مكتمل" : "completed scans"}
                    {project.monitoringState && <> · {ar ? "المتابعة" : "Monitoring"}: {project.monitoringState === "paused" ? (ar ? "متوقفة" : "paused") : (ar ? "مجدولة" : "scheduled")}</>}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    {ar ? "سُجل" : "Registered"}: {project.createdAt} UTC
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {project.latestScanId && (
                    <Button asChild variant="outline" size="sm">
                      <Link href={`/report?scan=${encodeURIComponent(project.latestScanId)}`}
                        aria-label={`${ar ? "آخر تقرير" : "Latest report"}: ${project.displayName}`}>
                        {ar ? "آخر تقرير" : "Latest report"}
                      </Link>
                    </Button>
                  )}
                  {project.canRename && editing?.id !== project.id && (
                    <Button type="button" variant="outline" size="sm" disabled={saving} onClick={() => begin(project)}
                      aria-label={`${ar ? "تعديل الاسم" : "Rename"}: ${project.displayName}`}>
                      {ar ? "تعديل الاسم" : "Rename"}
                    </Button>
                  )}
                </div>
              </div>
              {editing?.id === project.id && (
                <form onSubmit={save} className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
                  <label className="min-w-[180px] flex-1 text-xs font-bold text-slate-600">
                    {ar ? "اسم المشروع المعروض" : "Project display name"}
                    <Input required minLength={2} maxLength={80} value={value} disabled={saving}
                      onChange={(event) => {
                        if (!inFlight.current && currentEdit.current === editing) {
                          currentValue.current = event.target.value;
                          setValue(event.target.value);
                        }
                      }} className="mt-1" />
                  </label>
                  <div className="flex items-end gap-2">
                    <Button type="submit" disabled={saving || !project.canRename || project.displayName !== editing.expectedName || !validLabel} size="sm">
                      {saving ? (ar ? "جارٍ الحفظ" : "Saving") : (ar ? "حفظ" : "Save")}
                    </Button>
                    <Button type="button" variant="outline" disabled={saving} size="sm"
                      onClick={cancel}>
                      {ar ? "إلغاء" : "Cancel"}
                    </Button>
                  </div>
                  {!project.canRename && (
                    <p className="w-full text-xs text-amber-800" role="status">
                      {ar ? "لم يعد تعديل اسم هذا المشروع متاحًا بصلاحياتك الحالية. يمكنك نسخ مسودتك قبل إلغاء التعديل."
                        : "Your current permissions no longer allow renaming this project. You can copy your draft before cancelling."}
                    </p>
                  )}
                  {project.displayName !== editing.expectedName && (
                    <p className="w-full text-xs text-amber-800" role="status">
                      {ar ? "تغيّر اسم المشروع منذ بدء التعديل. احتفظ بمسودتك إن لزم، ثم ألغِ التعديل وافتحه مجددًا لمراجعة الاسم الحالي."
                        : "The project name changed since you started editing. Copy your draft if needed, then cancel and reopen to review the current name."}
                    </p>
                  )}
                  {!validLabel && value.length > 0 && (
                    <p className="w-full text-xs text-slate-600" role="status">
                      {ar ? "أدخل اسمًا من حرفين إلى 80 حرفًا دون محارف تحكم مخفية."
                        : "Enter 2–80 characters without hidden control characters."}
                    </p>
                  )}
                </form>
              )}
            </div>
          ))}
        </div>
      )}
      {error && <p role="alert" className="mt-4 text-sm font-bold text-red-700">{error}</p>}
      <p className="mt-5 text-xs leading-6 text-slate-500">
        {ar
          ? "إعادة تخصيص خانات المشروعات أو حذفها غير مفعلة؛ حفاظًا على سجل الفحوص وحدود الاستهلاك."
          : "Releasing or reassigning project slots is not enabled, to preserve scan history and usage limits."}
      </p>
    </section>
  );
}
