import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync("app/api/scans/route.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

let authenticated = true;
let authFailure = null;
let reportFailure = null;
let reportOverride;
let workspaceCalls = 0;
let entitlementCalls = 0;
const entitlementOrganizations = [];
let policyCalls = 0;
let workspaceFailure = true;
let entitlementFailure = false;
let reportReads = [];
let offlineScan = false;
let failureWriteError = null;
let failureWriteChanged = true;
const scanReservations = [];
const failureWrites = [];
let crawlCalls = 0;
const boundaryError = new Error("private workspace diagnostic for customer-1");
const loaded = { exports: {} };
new Function("require", "module", "exports", compiled)((specifier) => {
  if (specifier === "@/app/auth") return {
    getAuthenticatedUser: async () => {
      if (authFailure) throw authFailure;
      return authenticated ? { userId: "customer-1" } : null;
    },
  };
  if (specifier === "@/db/product") return {
    ensureWorkspace: async () => {
      workspaceCalls++;
      if (workspaceFailure) throw boundaryError;
      return { userId: "customer-1", organizationId: "org_customer-1" };
    },
    reportEntitlementForOrganization: async (organizationId) => {
      entitlementCalls++;
      entitlementOrganizations.push(organizationId);
      if (entitlementFailure) throw new Error("private entitlement diagnostic");
      return { planId: offlineScan ? "free" : "essential", canMonitor: !offlineScan };
    },
    findCachedScan: async () => null,
    getOrCreateSite: async () => ({ id: "test_site" }),
    createRunningScan: async (input) => {
      scanReservations.push(input);
      return "test_scan";
    },
    failScan: async (workspace, id, message, expectedStatus) => {
      failureWrites.push([workspace, id, message, expectedStatus]);
      if (failureWriteError) throw failureWriteError;
      return failureWriteChanged;
    },
    getReportForUser: async (userId, scanId) => {
      reportReads.push([userId, scanId]);
      if (reportFailure) throw reportFailure;
      if (reportOverride !== undefined) return reportOverride;
      return scanId === "scan_abc" ? { scan: { id: scanId }, entitlement: { reportLevel: "full" } } : null;
    },
  };
  if (specifier === "cloudflare:workers") return { env: {} };
  if (specifier === "@/lib/analysis-target") return {
    targetCacheKey: async () => "test_cache",
    parseTargetInput: (payload) => {
      const value = payload.input ?? payload.url;
      if (typeof value !== "string" || value.trim().length < 2 ||
          value.length > 500 ||
          !["auto", "website", "topic", "person", "brand"].includes(payload.kind ?? "auto"))
        throw new Error("invalid_input");
      return { input: value.trim(), kind: payload.kind ?? "auto", language: payload.language ?? "en",
        websiteUrl: payload.kind === "website" ? value.trim() : null, context: "" };
    },
  };
  if (specifier === "@/lib/analysis-policy") return {
    analysisPolicy: () => { policyCalls++; return { plan: offlineScan ? "free" : "essential" }; },
    configuredModels: () => [],
    policyFingerprint: () => "test_policy",
  };
  if (specifier === "@/lib/live-readiness") return {
    runLiveReadinessScan: async () => {
      crawlCalls++;
      throw new Error("private crawl diagnostic");
    },
  };
  // All scan work in these tests is offline and uses simulated reservations.
  if (specifier.startsWith("@/")) return {};
  throw new Error("Unexpected import " + specifier);
}, loaded, loaded.exports);

const { POST, GET } = loaded.exports;
async function assertUnavailable(response) {
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(await response.json(), { code: "temporarily_unavailable" });
}
const valid = JSON.stringify({ input: "https://example.com", kind: "website", language: "en" });
function request(body = valid, { headers = {}, noOrigin = false } = {}) {
  return new Request("https://recomvia.test/api/scans", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(noOrigin ? {} : { Origin: "https://recomvia.test" }),
      ...headers,
    },
    body,
  });
}

test("unauthenticated scan is rejected without any workspace or provider work", async () => {
  const before = workspaceCalls;
  authenticated = false;
  const response = await POST(request());
  authenticated = true;
  assert.equal(response.status, 401);
  assert.equal(workspaceCalls, before);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
});

test("billable scans require a same-origin browser request", async () => {
  const before = workspaceCalls;
  for (const req of [request(valid, { noOrigin: true }), request(valid, {
    headers: { Origin: "https://another.example" },
  })]) {
    const response = await POST(req);
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal(workspaceCalls, before);
});

test("billable scans reject non-JSON content types before workspace work", async () => {
  const before = workspaceCalls;
  for (const contentType of ["text/plain", "application/jsonp", "application/x-www-form-urlencoded", ""]) {
    const headers = contentType ? { "Content-Type": contentType } : { "Content-Type": "" };
    const response = await POST(request(valid, { headers }));
    assert.equal(response.status, 415, contentType);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  assert.equal(workspaceCalls, before);
});

test("billable scans reject invalid JSON or non-object payloads", async () => {
  const before = workspaceCalls;
  for (const payload of ["null", "[]", "42", '"text"', "{bad", ""]) {
    const response = await POST(request(payload));
    assert.equal(response.status, 400, payload);
  }
  assert.equal(workspaceCalls, before);
});

test("scan request limits count UTF-8 bytes, not JavaScript characters", async () => {
  const before = workspaceCalls;
  const cases = [
    [request(valid, { headers: { "Content-Length": "4001" } }), 413],
    [request(valid, { headers: { "Content-Length": "-1" } }), 400],
    [request(valid, { headers: { "Content-Length": "Infinity" } }), 400],
    [request(JSON.stringify({ input: "x".repeat(4001) })), 413],
    [request(JSON.stringify({ input: "🌐".repeat(1_050) })), 413],
  ];
  for (const [req, status] of cases) {
    const response = await POST(req);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal(workspaceCalls, before);
});

test("billable scans reject noncanonical declared lengths before workspace access", async () => {
  const before = workspaceCalls;
  for (const length of ["", "00", "0001", "+1", "1e3", "0x10", "4_000"]) {
    const response = await POST(request(valid, { headers: { "Content-Length": length } }));
    assert.equal(response.status, 400, `length=${JSON.stringify(length)}`);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal(workspaceCalls, before);
});

test("billable scans reject malformed UTF-8 even inside otherwise JSON-shaped bytes", async () => {
  const before = workspaceCalls;
  const malformed = Uint8Array.from([0x7b, 0x22, 0x78, 0x22, 0x3a, 0x22, 0xc3, 0x28, 0x22, 0x7d]);
  const response = await POST(request(malformed));
  assert.equal(response.status, 400);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(workspaceCalls, before);
});

test("billable scans accept valid Arabic UTF-8 split across stream chunks", async () => {
  const before = workspaceCalls;
  const bytes = new TextEncoder().encode(JSON.stringify({
    input: "مدونة عربية", kind: "topic", language: "ar",
  }));
  const splitAt = bytes.findIndex((byte) => byte > 0x7f) + 1;
  assert.ok(splitAt > 1 && splitAt < bytes.length);
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.subarray(0, splitAt));
      controller.enqueue(bytes.subarray(splitAt));
      controller.close();
    },
  });
  const req = new Request("https://recomvia.test/api/scans", {
    method: "POST", duplex: "half", body,
    headers: { Origin: "https://recomvia.test", "Content-Type": "application/json" },
  });
  await assertUnavailable(await POST(req));
  assert.equal(workspaceCalls, before + 1);
});

test("invalid scan targets return 400 before workspace reads or provider setup", async () => {
  const before = workspaceCalls;
  for (const payload of [
    {}, { input: "" }, { input: "a" }, { input: 123 },
    { input: "Valid topic", kind: "unsupported" },
    { input: "a".repeat(501), kind: "topic" },
  ]) {
    const response = await POST(request(JSON.stringify(payload)));
    assert.equal(response.status, 400, JSON.stringify(payload));
    assert.deepEqual(await response.json(), {
      code: "invalid_input",
      error: "Enter a public URL, name, brand or topic.",
    });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal(workspaceCalls, before, "malformed targets must not touch account data");
});

test("valid JSON with charset passes the ingress gate without starting a provider", async () => {
  const before = workspaceCalls;
  await assertUnavailable(await POST(request(valid, { headers: { "Content-Type": "application/json; charset=utf-8" } })));
  assert.equal(workspaceCalls, before + 1);
});

test("identity confirmation rejects malformed selectors before workspace or provider work", async () => {
  const before = workspaceCalls;
  const cases = [
    { scanId: "", candidateId: "candidate_1" },
    { scanId: "../another-scan", candidateId: "candidate_1" },
    { scanId: "scan_1", candidateId: "../other" },
    { scanId: "scan_1", candidateId: "x".repeat(101) },
    { scanId: "x".repeat(101), candidateId: "candidate_1" },
    { scanId: "scan_1", candidateId: 1 },
    { scanId: 7, candidateId: "candidate_1" },
    { scanId: "scan_1" },
    { scanId: "scan_1", candidateId: "candidate_1\\n" },
  ];
  for (const payload of cases) {
    const response = await POST(request(JSON.stringify(payload)));
    assert.equal(response.status, 400, JSON.stringify(payload));
    assert.deepEqual(await response.json(), { code: "invalid_choice" });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  assert.equal(workspaceCalls, before, "invalid confirmation IDs must not touch workspace data");
});

test("orphan identity candidates never start a new billable scan", async () => {
  const before = workspaceCalls;
  for (const candidateId of ["candidate_1", "", "../other", 1, null]) {
    // An otherwise valid website request must not turn an incomplete
    // identity confirmation into a fresh scan or provider invocation.
    const response = await POST(request(JSON.stringify({
      input: "https://example.com", kind: "website", language: "en", candidateId,
    })));
    assert.equal(response.status, 400, JSON.stringify(candidateId));
    assert.deepEqual(await response.json(), { code: "invalid_choice" });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal(workspaceCalls, before, "orphan confirmations must not access workspace data");
});

test("valid identity confirmation selectors reach the existing authenticated workflow", async () => {
  const before = workspaceCalls;
  await assertUnavailable(await POST(request(JSON.stringify({ scanId: "scan_abc", candidateId: "candidate_2" }))));
  assert.equal(workspaceCalls, before + 1, "valid IDs must not be rejected by ingress validation");
});

test("private scan lookup rejects missing, repeated, malformed and oversized selectors before database access", async () => {
  reportReads = [];
  const invalid = [
    "", "?scan", "?scan=", "?scan=scan_abc&scan=scan_abc",
    "?scan=scan_abc&scan=other", "?scan=../other",
    "?scan=%00", "?scan=%20scan_abc", "?scan=scan%2Fabc",
    "?scan=" + "a".repeat(101),
  ];
  for (const query of invalid) {
    const response = await GET(new Request("https://recomvia.test/api/scans" + query));
    assert.equal(response.status, 400, query);
    assert.deepEqual(await response.json(), { code: "invalid_input" });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.deepEqual(reportReads, [], "rejected selectors must not query private reports");
});

test("private scan lookup is authenticated and owner-scoped for valid identifiers", async () => {
  reportReads = [];
  authenticated = false;
  const anonymous = await GET(new Request("https://recomvia.test/api/scans?scan=scan_abc"));
  authenticated = true;
  assert.equal(anonymous.status, 401);
  assert.deepEqual(reportReads, []);

  const request = (id) => new Request("https://recomvia.test/api/scans?scan=" + id);
  const found = await GET(request("scan_abc"));
  assert.equal(found.status, 200);
  assert.equal(found.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await found.json(), {
    scan: { id: "scan_abc" }, entitlement: { reportLevel: "full" },
  });
  const missing = await GET(request("scan_other"));
  assert.equal(missing.status, 404);
  assert.deepEqual(reportReads, [
    ["customer-1", "scan_abc"],
    ["customer-1", "scan_other"],
  ], "all private reads must remain scoped to the signed-in user");
});

test("scan upload deadline cannot be extended by partial chunks or slow cancellation", async (t) => {
  const before = workspaceCalls;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let controller;
  let cancelled = false;
  let finishCleanup;
  const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
  const body = new ReadableStream({
    start(value) {
      controller = value;
      value.enqueue(new TextEncoder().encode('{"input":'));
    },
    cancel() {
      cancelled = true;
      return cleanup;
    },
  });
  const pending = POST(new Request("https://recomvia.test/api/scans", {
    method: "POST", duplex: "half", body,
    headers: { Origin: "https://recomvia.test", "Content-Type": "application/json" },
  }));
  try {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(4999);
    assert.equal(cancelled, false);
    controller.enqueue(new TextEncoder().encode('"Valid topic","kind":"topic"}'));
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1);
    const response = await Promise.race([
      pending,
      new Promise((resolve) => setImmediate(() => resolve(null))),
    ]);
    assert.equal(cancelled, true);
    assert.ok(response, "timeout must not await upstream cleanup");
    assert.equal(response.status, 408);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(body.locked, false);
    assert.equal(workspaceCalls, before);
  } finally {
    if (!cancelled) controller.close();
    finishCleanup();
    await pending;
    t.mock.timers.reset();
  }
});

test("malformed and oversized scan streams are cancelled without waiting for cleanup", async () => {
  const before = workspaceCalls;
  for (const [bytes, status] of [[new Uint8Array([0xff]), 400], [new Uint8Array(4001), 413]]) {
    let controller;
    let cancelled = false;
    let finishCleanup;
    const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
    const body = new ReadableStream({
      start(value) {
        controller = value;
        value.enqueue(bytes);
      },
      cancel() {
        cancelled = true;
        return cleanup;
      },
    });
    const pending = POST(new Request("https://recomvia.test/api/scans", {
      method: "POST", duplex: "half", body,
      headers: { Origin: "https://recomvia.test", "Content-Type": "application/json" },
    }));
    try {
      const response = await Promise.race([
        pending,
        new Promise((resolve) => setImmediate(() => resolve(null))),
      ]);
      assert.equal(cancelled, true);
      assert.ok(response, "invalid upload must not await upstream cleanup");
      assert.equal(response.status, status);
      assert.equal(body.locked, false);
      assert.equal(workspaceCalls, before);
    } finally {
      if (!cancelled) controller.close();
      finishCleanup();
      await pending;
    }
  }
});

test("a completed scan upload clears its deadline before entering the workspace", async (t) => {
  const before = workspaceCalls;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const req = request(JSON.stringify({ input: "موضوع عربي", kind: "topic", language: "ar" }));
    await assertUnavailable(await POST(req));
    assert.equal(req.body.locked, false);
    t.mock.timers.tick(5000);
    assert.equal(workspaceCalls, before + 1);
  } finally {
    t.mock.timers.reset();
  }
});

test("scan identity failures fail closed before private reads or provider work", async () => {
  const before = workspaceCalls;
  reportReads = [];
  authFailure = new Error("private@example.test session-token diagnostic");
  try {
    for (const response of [
      await GET(new Request("https://recomvia.test/api/scans?scan=scan_abc")),
      await POST(request()),
    ]) {
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { code: "temporarily_unavailable" });
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    }
    assert.deepEqual(reportReads, []);
    assert.equal(workspaceCalls, before);
  } finally {
    authFailure = null;
  }
  const recovered = await GET(new Request("https://recomvia.test/api/scans?scan=scan_abc"));
  assert.equal(recovered.status, 200);
  assert.deepEqual(reportReads, [["customer-1", "scan_abc"]]);
});

test("private report store outages return generic non-cacheable 503 and recover", async () => {
  reportReads = [];
  const req = new Request("https://recomvia.test/api/scans?scan=scan_abc");
  reportFailure = new Error("private database diagnostic for customer-1");
  try {
    const response = await GET(req);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: "temporarily_unavailable" });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  } finally {
    reportFailure = null;
  }
  const recovered = await GET(req);
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), {
    scan: { id: "scan_abc" }, entitlement: { reportLevel: "full" },
  });
  assert.deepEqual(reportReads, [["customer-1", "scan_abc"], ["customer-1", "scan_abc"]]);
});

test("scan account-store outages fail closed before provider setup and do not retry", async () => {
  const before = [workspaceCalls, entitlementCalls, policyCalls];
  const body = JSON.stringify({ input: "موضوع عربي", kind: "topic", language: "ar" });
  try {
    await assertUnavailable(await POST(request(body)));
    assert.deepEqual([workspaceCalls, entitlementCalls, policyCalls],
      [before[0] + 1, before[1], before[2]]);

    workspaceFailure = false;
    entitlementFailure = true;
    await assertUnavailable(await POST(request(body)));
    assert.deepEqual([workspaceCalls, entitlementCalls, policyCalls],
      [before[0] + 2, before[1] + 1, before[2]]);

    entitlementFailure = false;
    const recovered = await POST(request(body));
    // With no configured engines, the recovered preflight stops safely here.
    assert.equal(recovered.status, 503);
    assert.deepEqual(await recovered.json(), { code: "engine_unavailable" });
    assert.deepEqual([workspaceCalls, entitlementCalls, policyCalls],
      [before[0] + 3, before[1] + 2, before[2] + 1]);
    assert.deepEqual(entitlementOrganizations.slice(before[1]), ["org_customer-1", "org_customer-1"],
      "entitlement must be resolved against the already authenticated workspace");
  } finally {
    workspaceFailure = true;
    entitlementFailure = false;
  }
});

test("scan preflight cancels rejected uploads without reading or awaiting transport cleanup", async () => {
  const before = [workspaceCalls, entitlementCalls, policyCalls];
  for (const [headers, status, code] of [
    [{ Origin: "https://evil.example" }, 403, "invalid_origin"],
    [{ "Content-Type": "application/jsonp" }, 415, "invalid_input"],
    [{ "Content-Length": "01" }, 400, "invalid_input"],
    [{ "Content-Length": "4001" }, 413, "invalid_input"],
    [{}, 401, "sign_in"],
    [{}, 503, "temporarily_unavailable"],
  ]) {
    let reads = 0;
    let cancelled = false;
    let finishCleanup;
    const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
    const body = new ReadableStream({
      pull() { reads += 1; },
      cancel() { cancelled = true; return cleanup; },
    }, { highWaterMark: 0 });
    const req = new Request("https://recomvia.test/api/scans", {
      method: "POST", duplex: "half", body,
      headers: { Origin: "https://recomvia.test", "Content-Type": "application/json", ...headers },
    });
    authenticated = status !== 401;
    authFailure = status === 503 ? new Error("private session diagnostic") : null;
    const pending = POST(req);
    try {
      const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
      assert.ok(response, "preflight must not wait for cancellation");
      assert.equal(response.status, status);
      assert.equal((await response.json()).code, code);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(cancelled, true);
      assert.equal(reads, 0);
      assert.deepEqual([workspaceCalls, entitlementCalls, policyCalls], before);
    } finally {
      authenticated = true;
      authFailure = null;
      finishCleanup();
      await pending;
    }
  }
});

test("scan preflight suppresses cancellation failures and allows subsequent Arabic input", async () => {
  const before = [workspaceCalls, entitlementCalls, policyCalls];
  const body = new ReadableStream({
    cancel() { return Promise.reject(new Error("private transport diagnostic")); },
  }, { highWaterMark: 0 });
  const req = new Request("https://recomvia.test/api/scans", {
    method: "POST", duplex: "half", body,
    headers: { Origin: "https://recomvia.test", "Content-Type": "text/plain" },
  });
  const rejected = await POST(req);
  assert.equal(rejected.status, 415);
  assert.deepEqual(await rejected.json(), { code: "invalid_input", error: "JSON content type required." });
  assert.deepEqual([workspaceCalls, entitlementCalls, policyCalls], before);
  await assertUnavailable(await POST(request(JSON.stringify({ input: "موضوع عربي", kind: "topic", language: "ar" }))));
  assert.deepEqual([workspaceCalls, entitlementCalls, policyCalls], [before[0] + 1, before[1], before[2]]);
});


test("scan failure status write outages return private 503 without retrying reserved work", async () => {
  const before = [scanReservations.length, failureWrites.length, crawlCalls];
  workspaceFailure = false;
  offlineScan = true;
  try {
    failureWriteError = new Error("private database diagnostic for customer-1");
    await assertUnavailable(await POST(request()));
    assert.deepEqual([scanReservations.length, failureWrites.length, crawlCalls],
      before.map((count) => count + 1));
    assert.deepEqual(failureWrites.at(-1), [
      { userId: "customer-1", organizationId: "org_customer-1" },
      "test_scan", "Analysis did not complete. Please retry later.", "running",
    ]);

    failureWriteError = null;
    failureWriteChanged = false;
    await assertUnavailable(await POST(request()));
    assert.deepEqual([scanReservations.length, failureWrites.length, crawlCalls],
      before.map((count) => count + 2));

    failureWriteChanged = true;
    const response = await POST(request());
    assert.equal(response.status, 422);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.deepEqual(await response.json(), {
      code: "scan_failed", error: "Analysis could not be completed.", scanId: "test_scan",
    });
    assert.deepEqual([scanReservations.length, failureWrites.length, crawlCalls],
      before.map((count) => count + 3));
  } finally {
    workspaceFailure = true;
    offlineScan = false;
    failureWriteError = null;
    failureWriteChanged = true;
  }
});


test("private scan lookup rejects a mismatched returned report without leaking its data", async () => {
  reportReads = [];
  const request = new Request("https://recomvia.test/api/scans?scan=scan_abc");
  try {
    for (const id of ["scan_other", "SCAN_ABC", ""]) {
      reportOverride = {
        scan: { id, findings: [{ text: "private report evidence" }] },
        entitlement: { reportLevel: "full" },
      };
      const response = await GET(request);
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.deepEqual(await response.json(), { code: "not_found" });
    }
  } finally {
    reportOverride = undefined;
  }
  const recovered = await GET(request);
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), {
    scan: { id: "scan_abc" }, entitlement: { reportLevel: "full" },
  });
  assert.deepEqual(reportReads, Array.from({ length: 4 }, () => ["customer-1", "scan_abc"]));
});
