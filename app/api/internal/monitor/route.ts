import { env } from "cloudflare:workers";
import { monitoringScanStatus } from "@/lib/monitoring-scan-status";
import { claimMonitoringJob, discardMonitoringLease, isMonitoringJobCurrent, releaseMonitoringJob } from "@/db/analysis";
import { runScanForUser } from "@/app/api/scans/route";
import type { AnalysisTarget, TargetInput } from "@/lib/analysis-target";
export const runtime = "edge";

const privateHeaders = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const respond = (data: unknown, status = 200) => Response.json(data, { status, headers: privateHeaders });

function reject(request: Request, code: string, status: number) {
  // A tick has no upload. Do not wait for untrusted transport cleanup.
  void request.body?.cancel().catch(() => undefined);
  return respond({ code }, status);
}

export async function POST(request: Request) {
  const secret = env.MONITORING_SECRET;
  if (!secret || secret.length < 32) return reject(request, "not_configured", 503);
  const supplied = request.headers.get("authorization") || "";
  const expected = `Bearer ${secret}`;
  // The scheduled worker sends a single Bearer credential. Bound untrusted input
  // before hashing, while preserving any intentionally longer configured secret.
  if (!supplied.startsWith("Bearer ") || supplied.length > Math.max(1_024, expected.length)) {
    return reject(request, "unauthorized", 401);
  }
  // Digest first: compare fixed-length values without logging either credential.
  const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  try {
    const [a, b] = await Promise.all([digest(supplied), digest(expected)]);
    let difference = 0; for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
    if (difference) return reject(request, "unauthorized", 401);
  } catch {
    // Authentication infrastructure failure must not claim a lease or expose diagnostics.
    return reject(request, "monitor_unavailable", 503);
  }
  // The authenticated scheduler sends only a Bearer credential, never a payload.
  // Reject unexpected uploads before claiming a lease or starting billable work.
  const length = request.headers.get("content-length");
  if (request.body !== null || (length !== null && length !== "0"))
    return reject(request, "invalid_input", 400);
  let job: Awaited<ReturnType<typeof claimMonitoringJob>>;
  try {
    job = await claimMonitoringJob();
  } catch {
    // A failed claim may already have written a lease. Do not retry or scan.
    return respond({ code: "monitor_unavailable" }, 503);
  }
  if (!job) return respond({ processed: 0 });
  try {
    if (!(await isMonitoringJobCurrent(job))) {
      await discardMonitoringLease(job);
      return respond({ processed: 0 });
    }
  } catch {
    // Do not start a scan when the lease cannot be verified.
    return respond({ code: "monitor_unavailable" }, 503);
  }
  let status = "monitor_failed", pause = false;
  try {
    const user = { userId: job.userId, email: job.email, displayName: job.displayName, fullName: job.displayName };
    const input = JSON.parse(job.inputJson) as TargetInput;
    const target = JSON.parse(job.targetJson) as AnalysisTarget;
    const result = await runScanForUser(user, { input: input.input, kind: input.kind, context: input.context, language: input.language }, { monitoring: { organizationId: job.organizationId }, confirmedTarget: target });
    status = await monitoringScanStatus(result);
    pause = ["workspace_changed", "subscription_required", "project_limit", "needs_confirmation", "identity_unresolved", "plan_changed"].includes(status);
  } catch { status = "monitor_failed"; }
  try {
    await releaseMonitoringJob(job, status, pause);
  } catch {
    // A release may have committed despite the error. Never repeat the scan
    // or release here; the existing lease and next-run policy govern recovery.
    return respond({ code: "monitor_unavailable" }, 503);
  }
  return respond({ processed: 1, status });
}
