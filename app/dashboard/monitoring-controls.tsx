"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { useSiteLocale } from "@/hooks/use-site-locale";
import type { MonitoringScheduleSummary } from "@/db/monitoring-controls";

// The server stores SQLite datetime() values in UTC, without an offset.
function isSavedUtcDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const iso = value.replace(" ", "T") + ".000Z";
  const parsed = new Date(iso);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === iso;
}

export function MonitoringControls({
  initialSchedules, canMonitor,
}: {
  initialSchedules: MonitoringScheduleSummary[];
  canMonitor: boolean;
}) {
  const ar = useSiteLocale() === "ar";
  const router = useRouter();
  const [optimistic, setOptimistic] = useState<{
    source: MonitoringScheduleSummary[]; schedules: MonitoringScheduleSummary[];
  } | null>(null);
  const schedules = optimistic?.source === initialSchedules ? optimistic.schedules : initialSchedules;
  const current = useRef({ source: initialSchedules, schedules, canMonitor });
  // Refreshed server data takes precedence over confirmations from an older snapshot.
  useLayoutEffect(() => {
    current.current = { source: initialSchedules, schedules, canMonitor };
  }, [initialSchedules, schedules, canMonitor]);
  const inFlight = useRef(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");

  async function changeState(schedule: MonitoringScheduleSummary) {
    // React state alone cannot prevent two clicks before the next render.
    // Reject callbacks captured for a schedule that has already changed.
    if (inFlight.current || current.current.source !== initialSchedules ||
        !current.current.schedules.includes(schedule)) return;
    const action = schedule.state === "active" ? "pause" : "resume";
    if (action === "resume" && !current.current.canMonitor) return;
    inFlight.current = true;
    setBusyId(schedule.id);
    setError("");
    const controller = new AbortController();
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // One deadline for confirmation headers and body, even if abort is ignored.
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        reject(new Error("Monitoring confirmation deadline"));
      }, 10_000);
    });
    try {
      const response = await Promise.race([fetch("/api/monitoring/control", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // Keep private schedule identifiers on the intended endpoint.
        redirect: "error",
        referrerPolicy: "origin",
        body: JSON.stringify({ scheduleId: schedule.id, action }),
        signal: controller.signal,
      }), deadline]);
      const payload: unknown = await Promise.race([response.json(), deadline]);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new Error("Invalid monitoring confirmation");
      }
      const result = payload as Record<string, unknown>;
      const expectedState: MonitoringScheduleSummary["state"] = action === "pause" ? "paused" : "active";
      // Never apply a confirmation for a different schedule to the selected row.
      if (!response.ok || result.scheduleId !== schedule.id || result.state !== expectedState ||
          !isSavedUtcDate(result.nextRunAt) || result.scanStarted !== false) {
        throw new Error("Monitoring update failed");
      }
      const nextRunAt = result.nextRunAt;
      if (current.current.source === initialSchedules && current.current.schedules.includes(schedule)) {
        const next = current.current.schedules.map((item) => item.id === schedule.id
          ? { ...item, state: expectedState, nextRunAt } : item);
        current.current = { ...current.current, schedules: next };
        setOptimistic({ source: initialSchedules, schedules: next });
      }
      router.refresh();
    } catch {
      setError(timedOut
        ? (ar ? "انتهت مهلة التأكيد. ربما تغيرت حالة المتابعة بالفعل؛ حدّث الصفحة للتحقق قبل إعادة المحاولة."
          : "Confirmation timed out. Monitoring may already have changed; refresh to verify before retrying.")
        : (ar ? "تعذّر تأكيد تحديث حالة المتابعة. ربما تغيرت الحالة بالفعل؛ حدّث الصفحة للتحقق قبل إعادة المحاولة."
          : "Could not confirm the monitoring update. Its state may already have changed; refresh to verify before retrying."));
    } finally {
      clearTimeout(timer);
      inFlight.current = false;
      setBusyId(null);
    }
  }

  if (!schedules.length && !canMonitor) return null;
  return (
    <section className="mt-8 rounded-3xl border border-slate-200 bg-white p-6">
      <h2 className="text-lg font-extrabold">{ar ? "المتابعة الدورية" : "Periodic monitoring"}</h2>
      <p className="mt-2 text-xs leading-6 text-slate-500">
        {ar
          ? "هذه جداول محفوظة وليست إثباتًا بأن المشغّل الخارجي مفعل. لا يبدأ إيقاف المتابعة أو استئنافها فحصًا جديدًا، وقد يكتمل تشغيل بدأ بالفعل."
          : "These are saved schedules, not confirmation that the external scheduler is active. Pausing or resuming never starts a scan; a run already in progress may finish."}
      </p>
      {!schedules.length ? (
        <p className="mt-5 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
          {ar ? "ستظهر مواعيد المتابعة بعد اكتمال أول تحليل مؤهل ضمن باقتك." : "Monitoring schedules will appear after the first eligible completed analysis."}
        </p>
      ) : (
        <div className="mt-5 space-y-3">
          {schedules.map((schedule) => {
            const actionLabel = busyId === schedule.id ? ar ? "جارٍ الحفظ…" : "Saving…" : schedule.state === "paused"
              ? ar ? "استئناف المتابعة" : "Resume monitoring"
              : ar ? "إيقاف المتابعة" : "Pause monitoring";
            return (
              <div key={schedule.id} className="flex flex-col gap-3 rounded-xl border border-slate-200 p-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0 flex-1">
                  <h3 className="font-bold" dir="auto">{schedule.targetName}</h3>
                  <p className="mt-1 text-xs text-slate-600">
                    {schedule.state === "paused" ? ar ? "متوقفة مؤقتًا" : "Paused" : ar ? "الجدولة مفعلة" : "Scheduled"}
                    {schedule.leaseUntil && <> · {ar ? "قد يكون هناك تشغيل جارٍ" : "A run may be in progress"}</>}
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    {ar ? "الموعد المحفوظ" : "Saved next run"}: {schedule.nextRunAt} UTC
                    {schedule.lastStatus && <> · {ar ? "آخر حالة" : "Last status"}: {schedule.lastStatus}</>}
                  </p>
                </div>
                <Button type="button" variant="outline" className="shrink-0 rounded-xl"
                  disabled={Boolean(busyId) || (schedule.state === "paused" && !canMonitor)}
                  aria-label={`${actionLabel}: ${schedule.targetName}`}
                  onClick={() => void changeState(schedule)}>
                  {actionLabel}
                </Button>
              </div>
            );
          })}
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-sm font-semibold text-red-700">{error}</p>}
    </section>
  );
}
