import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync("app/api/internal/monitor/route.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

// Load the real classifier so route-level regression tests exercise its contract.
const classifier = { exports: {} };
const classifierSource = readFileSync("lib/monitoring-scan-status.ts", "utf8");
const classifierCompiled = ts.transpileModule(classifierSource, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
new Function("module", "exports", classifierCompiled)(classifier, classifier.exports);

const env = { MONITORING_SECRET: "s".repeat(48) };
let claimCalls = 0;
let scanCalls = 0;
let claimFailure = false;
let releaseFailure = false;
let releaseAttempts = 0;
let preflightCurrent = true;
let preflightFailure = false;
let discardFailure = false;
let preflightCalls = 0;
let discardCalls = 0;
let digests = 0;
let digestFailure = null;
let pendingJob = null;
let scanResponse = null;
const releases = [];
const crypto = {
  subtle: {
    digest: (...args) => {
      digests++;
      if (digestFailure === "sync") throw new Error("private crypto diagnostics");
      if (digestFailure === "async") return Promise.reject(new Error("private crypto diagnostics"));
      return webcrypto.subtle.digest(...args);
    },
  },
};
const loaded = { exports: {} };
new Function("require", "module", "exports", "crypto", compiled)((name) => {
  if (name === "cloudflare:workers") return { env };
  if (name === "@/lib/monitoring-scan-status") return classifier.exports;
  if (name === "@/db/analysis") return {
    claimMonitoringJob: async () => {
      claimCalls++;
      if (claimFailure) throw new Error("private claim diagnostics");
      return pendingJob;
    },
    isMonitoringJobCurrent: async (job) => {
      preflightCalls++;
      assert.equal(job, pendingJob);
      if (preflightFailure) throw new Error("private preflight diagnostics");
      return preflightCurrent;
    },
    discardMonitoringLease: async (job) => {
      discardCalls++;
      assert.equal(job, pendingJob);
      if (discardFailure) throw new Error("private discard diagnostics");
    },
    releaseMonitoringJob: async (job, status, pause) => {
      releaseAttempts++;
      assert.equal(job, pendingJob);
      if (releaseFailure) throw new Error("private release diagnostics");
      releases.push({ status, pause });
    },
  };
  if (name === "@/db/product") return {
    ensureWorkspace: async () => { assert.ok(pendingJob); return { organizationId: pendingJob.organizationId }; },
  };
  if (name === "@/app/api/scans/route") return {
    runScanForUser: async () => { scanCalls++; assert.ok(scanResponse); return scanResponse; },
  };
  throw new Error("Unexpected import: " + name);
}, loaded, loaded.exports, crypto);

const { POST } = loaded.exports;
const request = (authorization) => new Request("https://recomvia.test/api/internal/monitor", {
  method: "POST",
  headers: authorization === undefined ? {} : { Authorization: authorization },
});
function privateResponse(response, expectedStatus) {
  assert.equal(response.status, expectedStatus);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
}

test("unconfigured internal monitoring secret denies without touching jobs", async () => {
  const configuredSecret = env.MONITORING_SECRET;
  env.MONITORING_SECRET = "";
  privateResponse(await POST(request()), 503);
  env.MONITORING_SECRET = "short";
  privateResponse(await POST(request("Bearer short")), 503);
  env.MONITORING_SECRET = configuredSecret;
  assert.equal(claimCalls, 0);
  assert.equal(scanCalls, 0);
});

test("malformed or oversized Authorization fails before cryptography and job claims", async () => {
  const before = digests;
  for (const value of [
    undefined,
    "Basic " + env.MONITORING_SECRET,
    "bearer " + env.MONITORING_SECRET,
    "Bearer " + "x".repeat(1_025),
  ]) {
    const response = await POST(request(value));
    privateResponse(response, 401);
    assert.deepEqual(await response.json(), { code: "unauthorized" });
  }
  assert.equal(digests, before);
  assert.equal(claimCalls, 0);
});

test("wrong Bearer secret cannot claim monitoring jobs", async () => {
  const before = digests;
  privateResponse(await POST(request("Bearer " + "x".repeat(48))), 401);
  assert.equal(digests, before + 2);
  assert.equal(claimCalls, 0);
});

test("correct scheduled-worker Bearer token preserves idle success contract", async () => {
  const response = await POST(request("Bearer " + env.MONITORING_SECRET));
  privateResponse(response, 200);
  assert.deepEqual(await response.json(), { processed: 0 });
  assert.equal(claimCalls, 1);
  assert.equal(scanCalls, 0);
});

test("authenticated monitoring releases a claimed job with only a trusted result and pause policy", async () => {
  pendingJob = {
    userId: "test-user", email: "test@example.invalid", displayName: "Test",
    organizationId: "test-org",
    inputJson: JSON.stringify({ input: "Example", kind: "entity", language: "en" }),
    targetJson: "{}",
  };
  try {
    for (const [body, httpStatus, status, pause] of [
      [{ code: "completed" }, 500, "monitor_failed", false],
      [{ code: "subscription_required" }, 403, "subscription_required", true],
      [{ privateReport: "not returned" }, 201, "completed", false],
    ]) {
      scanResponse = Response.json(body, { status: httpStatus });
      const before = releases.length;
      const response = await POST(request("Bearer " + env.MONITORING_SECRET));
      privateResponse(response, 200);
      assert.deepEqual(await response.json(), { processed: 1, status });
      assert.equal(releases.length, before + 1);
      assert.deepEqual(releases.at(-1), { status, pause });
    }
  } finally {
    pendingJob = null;
    scanResponse = null;
  }
});

test("monitoring claim outage returns a private 503 without scanning or retrying", async () => {
  const before = [claimCalls, scanCalls, releaseAttempts];
  claimFailure = true;
  try {
    const response = await POST(request("Bearer " + env.MONITORING_SECRET));
    privateResponse(response, 503);
    assert.deepEqual(await response.json(), { code: "monitor_unavailable" });
    assert.deepEqual([claimCalls, scanCalls, releaseAttempts], [before[0] + 1, before[1], before[2]]);
  } finally {
    claimFailure = false;
  }
  const recovery = await POST(request("Bearer " + env.MONITORING_SECRET));
  privateResponse(recovery, 200);
  assert.deepEqual(await recovery.json(), { processed: 0 });
});

test("monitor preflight rejects stale leases and fails closed on storage errors", async () => {
  pendingJob = {
    userId: "test-user", email: "test@example.invalid", displayName: "Test",
    organizationId: "test-org",
    inputJson: JSON.stringify({ input: "Example", kind: "entity", language: "en" }),
    targetJson: "{}",
  };
  const before = [preflightCalls, discardCalls, scanCalls, releaseAttempts];
  try {
    preflightCurrent = false;
    const stale = await POST(request("Bearer " + env.MONITORING_SECRET));
    privateResponse(stale, 200);
    assert.deepEqual(await stale.json(), { processed: 0 });
    assert.deepEqual([preflightCalls, discardCalls, scanCalls, releaseAttempts],
      [before[0] + 1, before[1] + 1, before[2], before[3]]);
    preflightFailure = true;
    const unavailable = await POST(request("Bearer " + env.MONITORING_SECRET));
    privateResponse(unavailable, 503);
    assert.deepEqual(await unavailable.json(), { code: "monitor_unavailable" });
    assert.deepEqual([preflightCalls, discardCalls, scanCalls, releaseAttempts],
      [before[0] + 2, before[1] + 1, before[2], before[3]]);
    preflightFailure = false;
    discardFailure = true;
    const discardUnavailable = await POST(request("Bearer " + env.MONITORING_SECRET));
    privateResponse(discardUnavailable, 503);
    assert.deepEqual(await discardUnavailable.json(), { code: "monitor_unavailable" });
    assert.deepEqual([preflightCalls, discardCalls, scanCalls, releaseAttempts],
      [before[0] + 3, before[1] + 2, before[2], before[3]]);
  } finally {
    pendingJob = null;
    preflightCurrent = true;
    preflightFailure = false;
    discardFailure = false;
  }
});

test("monitoring release outage never repeats a scan or reports success", async () => {
  const before = [claimCalls, scanCalls, releaseAttempts, releases.length];
  pendingJob = {
    userId: "test-user", email: "test@example.invalid", displayName: "Test",
    organizationId: "test-org",
    inputJson: JSON.stringify({ input: "Example", kind: "entity", language: "en" }),
    targetJson: "{}",
  };
  scanResponse = Response.json({ privateReport: "not returned" }, { status: 201 });
  releaseFailure = true;
  try {
    const response = await POST(request("Bearer " + env.MONITORING_SECRET));
    privateResponse(response, 503);
    assert.deepEqual(await response.json(), { code: "monitor_unavailable" });
    assert.deepEqual([claimCalls, scanCalls, releaseAttempts, releases.length],
      [before[0] + 1, before[1] + 1, before[2] + 1, before[3]]);
  } finally {
    releaseFailure = false;
    pendingJob = null;
    scanResponse = null;
  }
  // The next tick can be idle when storage still holds a lease or future date.
  const recovery = await POST(request("Bearer " + env.MONITORING_SECRET));
  privateResponse(recovery, 200);
  assert.deepEqual(await recovery.json(), { processed: 0 });
  assert.equal(scanCalls, before[1] + 1);
});


test("monitor outcome classification discards unexpected success and oversized or malformed bodies", async () => {
  const { monitoringScanStatus } = classifier.exports;
  for (const mode of ["unexpected-success", "declared", "streamed", "invalid-utf8", "wrong-type"]) {
    let cancelled = 0;
    const headers = { "content-type": mode === "wrong-type" ? "text/html" : "application/json" };
    if (mode === "declared") headers["content-length"] = "65537";
    if (mode === "streamed") headers["content-length"] = "10";
    const body = new ReadableStream({
      start(controller) {
        if (mode === "streamed") {
          controller.enqueue(new Uint8Array(32768).fill(32));
          controller.enqueue(new Uint8Array(32769).fill(32));
        } else if (mode === "invalid-utf8") {
          controller.enqueue(Uint8Array.of(255));
        }
      },
      cancel() { cancelled++; },
    });
    const result = await monitoringScanStatus(new Response(body, {
      status: mode === "unexpected-success" ? 200 : 500,
      headers,
    }));
    assert.equal(result, "monitor_failed", mode);
    assert.equal(cancelled, 1, mode);
    assert.equal(body.locked, false, mode);
  }
});

test("bounded monitor outcomes preserve recognized decisions and Unicode", async () => {
  const { monitoringScanStatus } = classifier.exports;
  assert.equal(await monitoringScanStatus(Response.json({
    status: "needs_confirmation", candidates: [{ name: "اسم تجريبي" }],
  }, { status: 202 })), "needs_confirmation");
  assert.equal(await monitoringScanStatus(Response.json({
    code: "subscription_required",
  }, { status: 403 })), "subscription_required");
  assert.equal(await monitoringScanStatus(Response.json({
    code: "subscription_required",
  }, { status: 200 })), "monitor_failed");
});


test("monitor authentication digest outage fails closed without holding uploads or claiming jobs", async () => {
  const before = [claimCalls, scanCalls, releaseAttempts];
  for (const mode of ["sync", "async"]) {
    digestFailure = mode;
    let pulls = 0;
    let cancelled = 0;
    let finishCleanup;
    const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
    const body = new ReadableStream({
      pull() { pulls++; },
      cancel() { cancelled++; return cleanup; },
    }, { highWaterMark: 0 });
    const upload = new Request("https://recomvia.test/api/internal/monitor", {
      method: "POST",
      headers: { Authorization: "Bearer " + env.MONITORING_SECRET },
      body, duplex: "half",
    });
    const pending = POST(upload);
    try {
      const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
      assert.ok(response, "crypto failure must not wait for transport cleanup");
      privateResponse(response, 503);
      assert.deepEqual(await response.json(), { code: "monitor_unavailable" });
      assert.equal(pulls, 0);
      assert.equal(cancelled, 1);
      assert.deepEqual([claimCalls, scanCalls, releaseAttempts], before);
    } finally {
      finishCleanup();
      digestFailure = null;
      await pending;
    }
  }
  const recovery = await POST(request("Bearer " + env.MONITORING_SECRET));
  privateResponse(recovery, 200);
  assert.deepEqual(await recovery.json(), { processed: 0 });
  assert.deepEqual([claimCalls, scanCalls, releaseAttempts], [before[0] + 1, before[1], before[2]]);
});
