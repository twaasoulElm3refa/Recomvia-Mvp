import { env } from "cloudflare:workers";
import { createId } from "@/lib/ids";
import { analysisProjectKey, type AnalysisPolicy } from "@/lib/analysis-policy";
import type { AnalysisInsights } from "@/lib/analysis-insights";
import type { AnalysisTarget, TargetInput } from "@/lib/analysis-target";
import type { VisibilityEngineRun } from "@/lib/ai-visibility";
import type { Workspace } from "./product";
import type { CrawlUsage } from "@/lib/live-readiness";
const db = () => { if (!env.DB) throw new Error("Storage unavailable"); return env.DB; };

// Attribute incurred usage only to an owned scan, even if it finishes before the receipt arrives.
export async function recordPageCrawl(workspace: Workspace, scanId: string, url: string, usage: CrawlUsage, failed: boolean) {
  await db().prepare(`INSERT INTO cost_ledger (id,organization_id,scan_id,category,provider,units,cost_micros,metadata_json)
    SELECT ?,organization_id,id,'crawl','direct_fetch',?,0,? FROM scans WHERE id=? AND organization_id=?`)
    .bind(createId("crawl"), usage.requestCount,
      JSON.stringify({ url, ...usage, failed, costKnown: false, purpose: "additional_page_audit" }), scanId, workspace.organizationId).run();
}

export async function recordEngineCost(workspace: Workspace, scanId: string, run: VisibilityEngineRun) {
  if (["budget_exhausted", "model_rate_limited", "model_unavailable"].includes(run.error?.code || "")) return;
  await db().prepare(`INSERT OR IGNORE INTO cost_ledger
    (id, organization_id, scan_id, category, provider, units, cost_micros, metadata_json)
    SELECT ?, organization_id, id, 'ai_engine', ?, ?, ?, ? FROM scans WHERE id=? AND organization_id=?`)
    .bind(`engine_${run.id}`, run.provider, run.usage.totalTokens || 0, run.estimatedCostMicros ?? 0,
      JSON.stringify({ engineRunId: run.id, model: run.model, providerRunId: run.providerRunId, costKnown: run.estimatedCostMicros !== null, promptTokens: run.usage.inputTokens, completionTokens: run.usage.outputTokens, reasoningTokens: run.usage.reasoningTokens ?? null, visibleOutputTokens: run.usage.visibleOutputTokens ?? null, finishReason: run.finishReason ?? null, retryCount: run.retryCount, errorCode: run.error?.code || null, latencyMs: run.durationMs }), scanId, workspace.organizationId).run();
}
export async function scanCostGuard(workspace: Workspace, scanId: string, reserve: number) {
  const result = await db().prepare("SELECT cost_micros AS cost, metadata_json AS metadata FROM cost_ledger WHERE scan_id=? AND organization_id=? AND category='entity_discovery'").bind(scanId, workspace.organizationId).all<{ cost: number; metadata: string }>();
  return result.results.reduce((sum, row) => {
    // Only explicit, valid cost evidence may lower the unknown-call reserve.
    // Legacy or damaged metadata must not abort a scan or understate incurred usage.
    let known = false;
    try {
      const metadata = JSON.parse(row.metadata) as { costKnown?: unknown } | null;
      known = metadata?.costKnown === true;
    } catch {
      // Treat malformed metadata as unknown.
    }
    const validCost = Number.isSafeInteger(row.cost) && row.cost >= 0;
    const cost = validCost ? row.cost : 0;
    return sum + (known && validCost ? cost : Math.max(reserve, cost));
  }, 0);
}
export async function scanPolicyForOwner(workspace: Workspace, scanId: string) {
  return db().prepare("SELECT analysis_plan AS plan, analysis_policy_json AS policy FROM scans WHERE id=? AND organization_id=?").bind(scanId, workspace.organizationId).first<{ plan: string; policy: string }>();
}
export async function saveInsights(workspace: Workspace, scanId: string, input: TargetInput, insights: AnalysisInsights, score: number | null) {
  const previous = await db().prepare(`SELECT s.id, s.completed_at AS at, s.actual_visibility_score AS score, i.details_json AS details
    FROM scans s JOIN scan_insights i ON i.scan_id=s.id WHERE s.organization_id=? AND s.project_key=? AND s.id<>? AND s.status='completed'
    ORDER BY s.completed_at DESC, s.rowid DESC LIMIT 8`).bind(workspace.organizationId, analysisProjectKey(input), scanId).all<{ id: string; at: string; score: number | null; details: string }>();
  const validScore = (value: unknown): value is number => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 100;
  const history = previous.results.map((row) => {
    // Legacy or damaged history must not fail a fresh, already measured scan.
    // Keep its row visible but require explicit complete coverage for comparison.
    let comparable = false;
    try {
      const old = JSON.parse(row.details) as Partial<AnalysisInsights> | null;
      comparable = old?.basisKey === insights.basisKey &&
        old?.scope?.coverageComplete === true && insights.scope.coverageComplete === true;
    } catch {
      // Invalid historical JSON is not comparison evidence.
    }
    // A corrupt score is not a measurement; preserve the row but never use it as a baseline.
    return { scanId: row.id, at: row.at, score: validScore(row.score) ? row.score : null,
      comparable: comparable && (row.score === null || validScore(row.score)) };
  });
  const prior = history.find((item) => item.comparable && item.score !== null);
  const change = prior && validScore(score) ? { previousScanId: prior.scanId, percentagePoints: score - prior.score! } : null;
  // Check ownership and lifecycle in the same statement as the upsert.
  const result = await db().prepare(`INSERT INTO scan_insights (scan_id,details_json)
    SELECT id,? FROM scans WHERE id=? AND organization_id=? AND status='running'
    ON CONFLICT(scan_id) DO UPDATE SET details_json=excluded.details_json`)
    .bind(JSON.stringify({ ...insights, history, change }), scanId, workspace.organizationId).run();
  if (result.meta.changes !== 1) throw new Error("scan_insights_unavailable");
  insights.history = history;
  insights.change = change;
}

export async function scheduleMonitoring(workspace: Workspace, scanId: string, input: TargetInput, target: AnalysisTarget, policy: AnalysisPolicy) {
  if (!policy.monitoringDays) return;
  // Only a completed measurement for this workspace and project can schedule another one.
  // Recheck the initiating membership atomically: it may have been revoked during measurement.
  const projectKey = analysisProjectKey(input);
  const result = await db().prepare(`INSERT INTO monitoring_schedules
    (id,organization_id,user_id,project_key,input_json,target_json,last_scan_id,next_run_at)
    SELECT ?,?,?,?,?,?,?,datetime('now',?) FROM scans
    WHERE id=? AND organization_id=? AND project_key=? AND status='completed'
      AND EXISTS (SELECT 1 FROM organization_members om WHERE om.organization_id=scans.organization_id
        AND om.user_id=? AND ${validMonitoringMembership})
    ON CONFLICT(organization_id,project_key) DO UPDATE SET input_json=excluded.input_json, target_json=excluded.target_json,
      last_scan_id=excluded.last_scan_id, next_run_at=excluded.next_run_at,
      state=CASE WHEN monitoring_schedules.state='paused' THEN 'paused' ELSE 'active' END,
      last_status='completed', updated_at=CURRENT_TIMESTAMP
    WHERE monitoring_schedules.last_scan_id IS NOT excluded.last_scan_id
      AND NOT EXISTS (SELECT 1 FROM scans previous JOIN scans incoming ON incoming.id=excluded.last_scan_id
        WHERE previous.id=monitoring_schedules.last_scan_id AND previous.organization_id=excluded.organization_id
          AND previous.project_key=excluded.project_key AND previous.status='completed'
          AND (COALESCE(previous.completed_at,previous.created_at),previous.rowid) >
              (COALESCE(incoming.completed_at,incoming.created_at),incoming.rowid))`)
    .bind(createId("monitor"), workspace.organizationId, workspace.userId, projectKey, JSON.stringify(input), JSON.stringify(target), scanId, `+${policy.monitoringDays} days`, scanId, workspace.organizationId, projectKey, workspace.userId).run();
  if (result.meta.changes === 1) return;
  // A duplicate or older completion is a successful no-op, not a new monitoring interval.
  // Distinguish it from an invalid or foreign scan without performing another write.
  const alreadyScheduled = await db().prepare(`SELECT 1 FROM scans incoming
    JOIN monitoring_schedules m ON m.organization_id=incoming.organization_id AND m.project_key=incoming.project_key
    JOIN scans previous ON previous.id=m.last_scan_id AND previous.organization_id=m.organization_id
      AND previous.project_key=m.project_key AND previous.status='completed'
    WHERE incoming.id=? AND incoming.organization_id=? AND incoming.project_key=? AND incoming.status='completed'
      AND EXISTS (SELECT 1 FROM organization_members om WHERE om.organization_id=incoming.organization_id
        AND om.user_id=? AND ${validMonitoringMembership})
      AND (COALESCE(previous.completed_at,previous.created_at),previous.rowid) >=
          (COALESCE(incoming.completed_at,incoming.created_at),incoming.rowid)`)
    .bind(scanId, workspace.organizationId, projectKey, workspace.userId).first();
  if (!alreadyScheduled) throw new Error("monitoring_scan_unavailable");
}
export type MonitoringJob = { id: string; organizationId: string; userId: string; email: string; displayName: string; inputJson: string; targetJson: string; projectKey: string; lastScanId: string | null; leaseToken: string };
// Match the workspace guard: a legacy owner membership is only valid if
// the organization's authoritative owner agrees. Non-owner members remain valid.
const validMonitoringMembership = `(om.role <> 'owner' OR EXISTS (
  SELECT 1 FROM organizations o WHERE o.id=om.organization_id AND o.owner_user_id=om.user_id
))`;
const currentMonitoringMembership = `EXISTS (SELECT 1 FROM organization_members om
  WHERE om.organization_id=monitoring_schedules.organization_id AND om.user_id=monitoring_schedules.user_id
  AND ${validMonitoringMembership})`;

export async function claimMonitoringJob(): Promise<MonitoringJob | null> {
  const job = await db().prepare(`SELECT m.id, m.organization_id AS organizationId, m.user_id AS userId, u.email, COALESCE(u.display_name,u.email) AS displayName,
      m.input_json AS inputJson, m.target_json AS targetJson, m.project_key AS projectKey, m.last_scan_id AS lastScanId
    FROM monitoring_schedules m JOIN users u ON u.id=m.user_id
    JOIN organization_members om ON om.organization_id=m.organization_id AND om.user_id=m.user_id
    WHERE ${validMonitoringMembership} AND m.state='active' AND m.next_run_at<=datetime('now') AND (m.lease_until IS NULL OR m.lease_until<datetime('now'))
    ORDER BY m.next_run_at, m.rowid LIMIT 1`).first<Omit<MonitoringJob, "leaseToken">>();
  if (!job) return null;
  // Recheck the selected snapshot and membership atomically with the lease write.
  // A concurrent change must not authorize work from a stale selection.
  const token = createId("lease");
  const result = await db().prepare(`UPDATE monitoring_schedules SET lease_token=?, lease_until=datetime('now','+15 minutes')
    WHERE id=? AND state='active' AND next_run_at<=datetime('now') AND (lease_until IS NULL OR lease_until<datetime('now'))
      AND organization_id=? AND user_id=? AND last_scan_id IS ?
      AND project_key=? AND input_json=? AND target_json=?
      AND ${currentMonitoringMembership}`)
    .bind(token, job.id, job.organizationId, job.userId, job.lastScanId, job.projectKey, job.inputJson, job.targetJson).run();
  return result.meta.changes ? { ...job, leaseToken: token } : null;
}
// A claim is a snapshot, not permission to run after its lease or schedule changes.
export async function isMonitoringJobCurrent(job: MonitoringJob): Promise<boolean> {
  const current = await db().prepare(`SELECT 1 AS current_job FROM monitoring_schedules
    WHERE id=? AND lease_token=? AND organization_id=? AND user_id=?
      AND state='active' AND next_run_at<=datetime('now') AND lease_until>datetime('now')
      AND last_scan_id IS ? AND project_key=? AND input_json=? AND target_json=?
      AND ${currentMonitoringMembership}`)
    .bind(job.id, job.leaseToken, job.organizationId, job.userId, job.lastScanId, job.projectKey, job.inputJson, job.targetJson).first();
  return Boolean(current);
}

export async function discardMonitoringLease(job: MonitoringJob) {
  // Do not change the schedule or another worker's replacement lease.
  await db().prepare(`UPDATE monitoring_schedules SET lease_token=NULL, lease_until=NULL
    WHERE id=? AND lease_token=? AND organization_id=? AND user_id=?`)
    .bind(job.id, job.leaseToken, job.organizationId, job.userId).run();
}

export async function releaseMonitoringJob(job: MonitoringJob, status: string, pause = false) {
  // Release our lease without applying an obsolete outcome to a refreshed
  // measurement or a changed project/target, even if its last scan is unchanged.
  const snapshot = [job.lastScanId, job.projectKey, job.inputJson, job.targetJson];
  // Paused, rescheduled or expired work may release its own lease, but cannot
  // apply an outcome after a customer has resumed the schedule at a future slot
  // or the worker's workspace membership has ceased to authorize it.
  const changed = `(state<>'active' OR next_run_at>datetime('now') OR lease_until IS NULL OR lease_until<=datetime('now') OR NOT ${currentMonitoringMembership} OR (last_scan_id, project_key, input_json, target_json) IS NOT (?, ?, ?, ?))`;
  await db().prepare(`UPDATE monitoring_schedules SET lease_token=NULL, lease_until=NULL,
    last_status=CASE WHEN ${changed} THEN last_status ELSE ? END,
    state=CASE WHEN ${changed} THEN state WHEN ?=1 THEN 'paused' ELSE state END,
    next_run_at=CASE WHEN ${changed} OR ?='completed' THEN next_run_at ELSE datetime('now','+1 day') END,
    updated_at=CURRENT_TIMESTAMP WHERE id=? AND lease_token=? AND organization_id=? AND user_id=?`)
    .bind(...snapshot, status.slice(0,80), ...snapshot, Number(pause), ...snapshot, status, job.id, job.leaseToken, job.organizationId, job.userId).run();
}
