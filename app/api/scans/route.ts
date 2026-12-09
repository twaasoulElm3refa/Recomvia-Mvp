import { analysisPolicy, configuredModels, policyFingerprint } from "@/lib/analysis-policy";
import { auditPlanPages, runPlanVisibility } from "@/lib/plan-analysis";
import { buildAnalysisInsights } from "@/lib/analysis-insights";
import { recordEngineCost, recordPageCrawl, saveInsights, scanCostGuard, scanPolicyForOwner, scheduleMonitoring } from "@/db/analysis";
import { env } from "cloudflare:workers";
import { getAuthenticatedUser, type AuthUser } from "@/app/auth";
import {
  attachAnalysisTarget,
  claimIdentityChoice,
  completeScan,
  createRunningScan,
  ensureWorkspace,
  failScan,
  findCachedScan,
  getOrCreateSite,
  getMonitoringWorkspace,
  reportEntitlementForOrganization,
  getReportForUser,
  getScanForUser,
  storeDiscovery,
  type ScanCompletion,
} from "@/db/product";
import {
  businessContextForVisibility,
  type ActualVisibilityMeasurement,
} from "@/lib/ai-visibility";
import { OpenRouterEngineAdapter } from "@/lib/ai-engines/openrouter-engine-adapter";
import { runLiveReadinessScan, type LiveReadinessResult } from "@/lib/live-readiness";
import {
  contextForTarget,
  discoveryPrompt,
  generateTargetPrompts,
  parseTargetDiscovery,
  parseTargetInput,
  targetCacheKey,
  targetFromCandidate,
  TARGET_METHODOLOGY_VERSION,
  type AnalysisTarget,
  type IdentityCandidate,
  type TargetInput,
} from "@/lib/analysis-target";

export const runtime = "edge";
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers });

const MAX_SCAN_BODY_BYTES = 4_000;
const SCAN_BODY_TIMEOUT_MS = 5_000;
const SCAN_BODY_TIMED_OUT = Symbol("scan body timed out");

async function readBoundedScanBody(request: Request): Promise<string | null | typeof SCAN_BODY_TIMED_OUT> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  let timedOut = false;
  // One deadline for the entire upload, before any workspace or provider work.
  const timer = setTimeout(() => {
    timedOut = true;
    void reader.cancel().catch(() => undefined);
  }, SCAN_BODY_TIMEOUT_MS);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (timedOut) return SCAN_BODY_TIMED_OUT;
      if (done) break;
      size += value.byteLength;
      if (size > MAX_SCAN_BODY_BYTES) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } catch (error) {
    if (timedOut) return SCAN_BODY_TIMED_OUT;
    void reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

export async function GET(request: Request) {
  try {
    const user = await getAuthenticatedUser();
    if (!user) return json({ code: "sign_in" }, 401);
    const selectors = new URL(request.url).searchParams.getAll("scan");
    // Report IDs must be unambiguous and bounded before an account-scoped database read.
    if (selectors.length !== 1 || !/^[a-zA-Z0-9_-]{1,100}$/.test(selectors[0]))
      return json({ code: "invalid_input" }, 400);
    const scanId = selectors[0];
    const report = await getReportForUser(user.userId, scanId);
    // Never serialize a private report returned for a different scan.
    if (!report || report.scan.id !== scanId) return json({ code: "not_found" }, 404);
    return json({ scan: report.scan, entitlement: report.entitlement });
  } catch {
    // Do not turn an identity or report-store outage into a missing report
    // or expose private database/provider diagnostics through framework errors.
    return json({ code: "temporarily_unavailable" }, 503);
  }
}

function rejectUpload(request: Request, body: unknown, status: number) {
  // Reject unread uploads without waiting for upstream transport cleanup.
  void request.body?.cancel().catch(() => undefined);
  return json(body, status);
}

export async function POST(request: Request) {
  let user: AuthUser | null;
  try {
    user = await getAuthenticatedUser();
  } catch {
    // Fail closed before reading the body, accessing a workspace or starting a provider.
    return rejectUpload(request, { code: "temporarily_unavailable" }, 503);
  }
  if (!user)
    return rejectUpload(request, 
      { code: "sign_in", error: "Sign in before starting an analysis." },
      401,
    );

  // Scan execution can incur provider costs. Accept only browser requests from this origin.
  const origin = request.headers.get("origin");
  if (!origin || origin !== new URL(request.url).origin)
    return rejectUpload(request, { code: "invalid_origin", error: "Invalid request origin." }, 403);
  const mediaType = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/json")
    return rejectUpload(request, { code: "invalid_input", error: "JSON content type required." }, 415);

  const declaredLength = request.headers.get("content-length");
  if (declaredLength !== null) {
    // Only canonical decimal lengths are valid; stream bytes remain the authoritative cap.
    if (!/^(0|[1-9]\d*)$/.test(declaredLength))
      return rejectUpload(request, { code: "invalid_input", error: "Invalid request size." }, 400);
    if (Number(declaredLength) > MAX_SCAN_BODY_BYTES)
      return rejectUpload(request, { code: "invalid_input", error: "Request is too large." }, 413);
  }

  let payload: Record<string, unknown>;
  try {
    const body = await readBoundedScanBody(request);
    if (body === SCAN_BODY_TIMED_OUT)
      return json({ code: "invalid_input", error: "Request body timed out." }, 408);
    if (body === null)
      return json({ code: "invalid_input", error: "Request is too large." }, 413);
    const parsed: unknown = JSON.parse(body);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
      throw new Error("Invalid scan input");
    payload = parsed as Record<string, unknown>;
  } catch {
    return json({ code: "invalid_input", error: "Invalid request body." }, 400);
  }

  return runScanForUser(user, payload);
}

// The caller supplies authenticated identity. Options are internal-only, never copied from payload.
export async function runScanForUser(user: AuthUser, payload: Record<string, unknown>, options: { monitoring?: { organizationId: string }; confirmedTarget?: AnalysisTarget } = {}) {
  // A confirmation must carry both selectors. An orphan candidateId must not
  // fall through to a new, potentially billable analysis when input is also supplied.
  if ((payload.scanId === undefined) !== (payload.candidateId === undefined))
    return json({ code: "invalid_choice" }, 400);

  // Confirmation references are client-supplied. Reject malformed or oversized IDs
  // before workspace reads, quota checks or provider configuration work.
  if (payload.scanId !== undefined && (
    typeof payload.scanId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(payload.scanId) ||
    typeof payload.candidateId !== "string" || !/^[a-zA-Z0-9_-]{1,100}$/.test(payload.candidateId)
  )) return json({ code: "invalid_choice" }, 400);

  // Validate new scan targets before touching workspace, entitlements or provider setup.
  // Identity confirmations still use their stored, owner-scoped target instead.
  let requestedInput: TargetInput | null = null;
  if (payload.scanId === undefined) {
    try {
      requestedInput = parseTargetInput(payload);
    } catch {
      return json({
        code: "invalid_input",
        error: "Enter a public URL, name, brand or topic.",
      }, 400);
    }
  }

  let workspace: Awaited<ReturnType<typeof ensureWorkspace>>;
  let entitlement: Awaited<ReturnType<typeof reportEntitlementForOrganization>>;
  try {
    if (options.monitoring) {
      const existing = await getMonitoringWorkspace(user, options.monitoring.organizationId);
      if (!existing) return json({ code: "workspace_changed" }, 403);
      workspace = existing;
    } else workspace = await ensureWorkspace(user);
    // Resolve policy from the same workspace, without a second provisioning write.
    entitlement = await reportEntitlementForOrganization(workspace.organizationId);
  } catch {
    // An account-store outage must not reach quota reservation or provider setup.
    // Workspace initialization can have partially committed; do not retry here.
    return json({ code: "temporarily_unavailable" }, 503);
  }
  if (options.monitoring && !entitlement.canMonitor) return json({ code: "subscription_required" }, 403);
  const policy = analysisPolicy(entitlement.planId);
  let models: string[];
  try { models = configuredModels(policy, env); }
  catch { return json({ code: "analysis_configuration", error: "The models required for this plan have not been configured." }, 503); }
  if (policy.plan !== "free" && !models.length) return json({ code: "engine_unavailable" }, 503);
  const key = env.OPENROUTER_API_KEY?.trim();
  const mockAi = env.AI_TEST_MODE?.trim().toLowerCase() === "mock";
  const configuredTimeout = Number(env.OPENROUTER_SEARCH_TIMEOUT_MS);
  const searchTimeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout >= 10_000 && configuredTimeout <= 120_000
    ? configuredTimeout : 60_000;
  let remainingRateLimitRetries = 4;
  const adapters = key ? models.map((model) => new OpenRouterEngineAdapter({
          apiKey: key, model,
          maxRetries: 2,
          retryPermit: () => { if (remainingRateLimitRetries <= 0) return false; remainingRateLimitRetries--; return true; },
          timeoutMs: searchTimeoutMs,
          ...(mockAi ? { fetchImpl: fetch, testMode: "mock" as const } : {}),
        })) : [];
  const adapter = adapters[0] || null;
  const fingerprint = policyFingerprint(policy, models);
  let scanId: string | null = null;
  let completed = false;

  // A failed status write must not escape as a framework error or be retried.
  // The reservation may still exist; leave quota and recovery to the store.
  async function markScanFailed(id: string, message: string, expectedStatus: Parameters<typeof failScan>[3] = "running"): Promise<boolean> {
    try {
      return await failScan(workspace, id, message, expectedStatus);
    } catch {
      return false;
    }
  }

  async function finish(
    input: TargetInput,
    target: AnalysisTarget,
    cacheKey: string,
    result?: LiveReadinessResult,
    candidate?: IdentityCandidate,
  ) {
    await attachAnalysisTarget(workspace, scanId!, target, input, cacheKey);
    const baseContext =
      result?.discoveredContext || contextForTarget(target, candidate);
    const context =
      target.kind === "website" && baseContext.brand.value !== target.name
        ? {
            ...baseContext,
            brand: {
              value: target.name,
              confidence: target.identityConfirmed
                ? 100
                : baseContext.brand.confidence,
              evidence: target.identityConfirmed
                ? ["User-confirmed candidate anchored to submitted URL"]
                : baseContext.brand.evidence,
            },
          }
        : baseContext;
    const prompts = generateTargetPrompts(target, policy.promptLimit);
    const pages = result ? await auditPlanPages(result, policy, (url, usage, failed) => recordPageCrawl(workspace, scanId!, url, usage, failed)) : [];
    const visibility: ActualVisibilityMeasurement = await runPlanVisibility({ adapters, context, target, prompts, policy,
      initialCostMicros: await scanCostGuard(workspace, scanId!, policy.unknownCallReserveMicros),
      onRun: (run) => recordEngineCost(workspace, scanId!, run) });
    if (visibility.engineRuns.length && visibility.engineRuns.every((run) => run.error)) {
      if (!(await markScanFailed(scanId!, "All provider observations failed; no visibility score was assigned.")))
        return json({ code: "temporarily_unavailable" }, 503);
      return json({ code: "engine_failed", scanId }, 502);
    }
    const insights = await buildAnalysisInsights({ target, policy, models, prompts, runs: visibility.engineRuns, pages });
    await saveInsights(workspace, scanId!, input, insights, visibility.score);
    const completion: ScanCompletion = result || {
      sourceUrl: "",
      finalUrl: null,
      httpStatus: null,
      readinessScore: null,
      confidence: 0,
      issueCount: 0,
      criticalCount: 0,
      bytesFetched: 0,
      requestCount: 0,
      methodologyVersion: TARGET_METHODOLOGY_VERSION,
      actualVisibilityStatus: "not_measured",
      discoveredContext: context,
      categoryScores: {
        "Technical AEO": 0,
        "Content readiness": 0,
        "Authority & entity": 0,
      },
      findings: [],
    };
    // Persist first; the browser report is loaded separately after scheduling.
    await completeScan(workspace, scanId!, completion, visibility, { hydrate: false });
    completed = true;
    await scheduleMonitoring(workspace, scanId!, input, target, policy);
    // The authenticated internal scheduler only needs a completion acknowledgement.
    // Avoid reloading and serializing private reports or resetting the next run on a report-read outage.
    if (options.monitoring) return json({ status: "completed" }, 201);
    const report = await getReportForUser(workspace.userId, scanId!);
    if (!report || report.scan.id !== scanId) throw new Error("Stored report could not be loaded.");
    return json(
      {
        scan: report.scan,
        entitlement: report.entitlement,
        cached: false,
      },
      201,
    );
  }

  try {
    if (payload.scanId !== undefined) {
      if (
        typeof payload.scanId !== "string" ||
        typeof payload.candidateId !== "string"
      )
        return json({ code: "invalid_choice" }, 400);
      if (!adapter)
        return json(
          {
            code: "engine_unavailable",
            error: "AI analysis is not configured.",
          },
          503,
        );
      const pending = await getScanForUser(user.userId, payload.scanId);
      // Never accept a client-supplied biography or candidate. Read the stored, owner-scoped discovery.
      const candidate = pending?.discovery?.candidates.find(
        (item) => item.id === payload.candidateId,
      );
      if (
        !pending ||
        pending.organizationId !== workspace.organizationId ||
        !pending.targetInput ||
        !candidate ||
        pending.status !== "awaiting_identity"
      )
        return json({ code: "invalid_choice" }, 409);
      const reservedPolicy = await scanPolicyForOwner(workspace, pending.id);
      if (reservedPolicy && reservedPolicy.plan !== policy.plan && !(["growth", "pro"].includes(reservedPolicy.plan) && ["growth", "pro"].includes(policy.plan))) {
        if (!(await markScanFailed(pending.id, "Plan changed while awaiting identity. Start a new analysis.", "awaiting_identity")))
          return json({ code: "temporarily_unavailable" }, 503);
        return json({ code: "plan_changed" }, 409);
      }
      if (!(await claimIdentityChoice(workspace, pending.id)))
        return json({ code: "expired_choice" }, 409);
      scanId = pending.id;
      const target = targetFromCandidate(pending.targetInput, candidate, true);
      const cacheKey = await targetCacheKey(
        {
          ...pending.targetInput,
          context: `${pending.targetInput.context}|${candidate.name}|${candidate.sources.join("|")}`,
        },
        fingerprint,
        true,
      );
      if (pending.targetInput.websiteUrl) {
        const result = await runLiveReadinessScan(
          pending.targetInput.websiteUrl,
        );
        return await finish(
          pending.targetInput,
          {
            ...target,
            kind: "website",
            websiteUrl: pending.targetInput.websiteUrl,
            category: businessContextForVisibility(result.discoveredContext),
          },
          cacheKey,
          result,
          candidate,
        );
      }
      return await finish(pending.targetInput, target, cacheKey, undefined, candidate);
    }

    const input = requestedInput!;
    if (input.kind !== "website" && !adapter)
      return json(
        {
          code: "engine_unavailable",
          error: "Name and topic analysis requires the configured AI engine.",
        },
        503,
      );
    const cacheKey = await targetCacheKey(
      input,
      fingerprint,
      Boolean(adapter),
    );
    const cached = options.monitoring ? null : await findCachedScan(workspace, cacheKey);
    if (cached) {
      // The saved measurement already exists. A report-store outage is not a
      // failed analysis and must never fall through to a new provider run.
      try {
        const report = await getReportForUser(workspace.userId, cached.id);
        if (!report || report.scan.id !== cached.id)
          return json({ code: "temporarily_unavailable" }, 503);
        return json({
          scan: report.scan,
          entitlement: report.entitlement,
          cached: true,
        });
      } catch {
        return json({ code: "temporarily_unavailable" }, 503);
      }
    }
    const site = input.websiteUrl
      ? await getOrCreateSite(workspace, {
          host: new URL(input.websiteUrl).hostname.toLowerCase(),
          normalizedUrl: input.websiteUrl,
          language: input.language,
          country: "Auto-detected",
        })
      : null;
    scanId = await createRunningScan({
      workspace,
      siteId: site?.id || null,
      sourceUrl: input.websiteUrl || "",
      language: input.language,
      country: "Auto-detected",
      cacheKey,
      methodologyVersion: TARGET_METHODOLOGY_VERSION,
      scanKind:
        input.kind === "website"
          ? "readiness_and_actual_visibility"
          : "entity_visibility",
      targetInput: input,
      executionPolicy: policy,
    });

    if (input.websiteUrl) {
      const result = await runLiveReadinessScan(input.websiteUrl);
      const context = result.discoveredContext;
      if (result.identityCandidates.length > 1) {
        const discovery = {
          status: "ambiguous" as const,
          candidates: result.identityCandidates.slice(0, 4).map((item, index) => ({
            id: `candidate_${index + 1}`,
            kind: "brand" as const,
            name: item.name,
            description: item.evidence.join("; "),
            category: businessContextForVisibility(context),
            aliases: [],
            country: context.markets.value[0] || "Global",
            websiteUrl: input.websiteUrl,
            sources: [result.finalUrl],
          })),
          response: null,
        };
        await storeDiscovery(workspace, scanId, discovery);
        return json(
          {
            status: "needs_confirmation",
            scanId,
            candidates: discovery.candidates,
          },
          202,
        );
      }
      const target: AnalysisTarget = {
        kind: "website",
        input: input.input,
        name: context.brand.value,
        websiteUrl: input.websiteUrl,
        aliases: [],
        category: businessContextForVisibility(context),
        language: context.languages.value[0] || input.language,
        country: context.markets.value[0] || "Global",
        identityConfirmed: false,
      };
      return await finish(input, target, cacheKey, result);
    }
    if (input.kind === "topic")
      return await finish(
        input,
        {
          kind: "topic",
          input: input.input,
          name: input.input,
          websiteUrl: null,
          aliases: [],
          category: input.input,
          language: input.language,
          country: "Global",
          identityConfirmed: false,
        },
        cacheKey,
      );

    if (options.confirmedTarget && options.confirmedTarget.input === input.input && options.confirmedTarget.kind !== "website")
      return await finish(input, options.confirmedTarget, cacheKey);

    const response = await adapter!.run({
      prompt: discoveryPrompt(input),
      language: input.language,
      country: "Global",
      useSearch: true,
      maxOutputTokens: 600,
      expectedFormat: "discovery_json",
      searchResults: policy.searchResults, searchUses: policy.searchUses,
    });
    const discovery = parseTargetDiscovery(response, input);
    await storeDiscovery(workspace, scanId, discovery);
    if (response.error) {
      if (!(await markScanFailed(scanId, "The discovery provider could not complete this request.", "needs_clarification")))
        return json({ code: "temporarily_unavailable" }, 503);
      return json(
        {
          code: "engine_failed",
          scanId,
          error: "AI discovery is temporarily unavailable.",
        },
        502,
      );
    }
    if (discovery.status === "ambiguous")
      return json(
        {
          status: "needs_confirmation",
          scanId,
          candidates: discovery.candidates,
        },
        202,
      );
    if (discovery.status === "unresolved")
      return json(
        { status: "needs_clarification", scanId, code: "identity_unresolved" },
        202,
      );
    if (discovery.status === "topic")
      return await finish(
        input,
        {
          kind: "topic",
          input: input.input,
          name: input.input,
          websiteUrl: null,
          aliases: [],
          category: input.input,
          language: input.language,
          country: "Global",
          identityConfirmed: false,
        },
        cacheKey,
      );
    const candidate = discovery.candidates[0];
    return await finish(
      input,
      targetFromCandidate(input, candidate, false),
      cacheKey,
      undefined,
      candidate,
    );
  } catch (error) {
    // A stored measurement must survive failures in scheduling or report retrieval.
    // Never reclassify it as failed or repeat billable work in this request.
    if (completed) return json({ code: "temporarily_unavailable" }, 503);
    if (error instanceof Error && error.message === "plan_changed") return json({ code: "plan_changed" }, 409);
    if (error instanceof Error && error.message === "project_limit")
      return json({ code: "project_limit", error: "Your active plan's project limit has been reached." }, 403);
    if (error instanceof Error && error.message === "free_scan_limit")
      return json({ code: "free_scan_limit", error: "The free analysis allowance or retry limit has been reached." }, 429);
    if (error instanceof Error && error.message === "scan_limit")
      return json(
        {
          code: "scan_limit",
          error: "A project analysis is already running or the daily/monthly analysis allowance has been reached.",
        },
        429,
      );
    if (scanId && !(await markScanFailed(scanId, "Analysis did not complete. Please retry later.")))
      return json({ code: "temporarily_unavailable" }, 503);
    return json(
      {
        code: "scan_failed",
        error: "Analysis could not be completed.",
        scanId,
      },
      422,
    );
  }
}
