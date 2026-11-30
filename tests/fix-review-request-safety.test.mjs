import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const compiled = ts.transpileModule(readFileSync("app/api/fix-reviews/route.ts", "utf8"), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

let user = { userId: "customer-1" };
let identityUnavailable = false;
const writes = [];
let alreadyRequested = false;
class FixReviewNotAllowed extends Error {}
const loaded = { exports: {} };
new Function("require", "module", "exports", compiled)((name) => {
  if (name === "@/app/auth") return { getAuthenticatedUser: async () => {
    if (identityUnavailable) throw new Error("private identity diagnostics");
    return user;
  } };
  if (name === "@/db/fix-review") return {
    FixReviewNotAllowed,
    requestFindingReview: async (...args) => {
      writes.push(args);
      return {
        request: {
          id: "review-1", findingId: "finding_1", status: "review_requested",
          createdAt: "2026-11-30 00:00:00", organizationId: "private-org",
          internalAudit: "private-audit",
        },
        alreadyRequested, internalActor: "private-actor",
        executionEnabled: true, approved: true, creditsCharged: 42,
      };
    },
  };
  throw new Error("Unexpected import " + name);
}, loaded, loaded.exports);
const { POST } = loaded.exports;

const valid = JSON.stringify({ scanId: "scan-1", findingId: "finding_1" });
function request(body = valid, headers = {}) {
  return new Request("https://recomvia.test/api/fix-reviews", {
    method: "POST", body,
    headers: { "Content-Type": "application/json", Origin: "https://recomvia.test", ...headers },
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  });
}
function split(text, offset) {
  const bytes = new TextEncoder().encode(text);
  return new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, offset));
      controller.enqueue(bytes.slice(offset));
      controller.close();
    },
  });
}
function privateResponse(response) {
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
}

test("review intake blocks unauthenticated and off-origin requests before writes", async () => {
  user = null;
  const anonymous = await POST(request());
  user = { userId: "customer-1" };
  const offOrigin = await POST(request(valid, { Origin: "https://foreign.test" }));
  const missingOrigin = await POST(request(valid, { Origin: "" }));
  assert.equal(anonymous.status, 401);
  assert.equal(offOrigin.status, 403);
  assert.equal(missingOrigin.status, 403);
  for (const response of [anonymous, offOrigin, missingOrigin]) privateResponse(response);
  assert.equal(writes.length, 0);
});

test("review intake rejects non-JSON MIME and malformed declared lengths before writes", async () => {
  const cases = [
    [request(valid, { "Content-Type": "application/jsonp" }), 415],
    [request(valid, { "Content-Type": "text/plain" }), 415],
    [request(valid, { "Content-Length": "-1" }), 400],
    [request(valid, { "Content-Length": "01" }), 400],
    [request(valid, { "Content-Length": "Infinity" }), 400],
    [request(valid, { "Content-Length": "501" }), 413],
  ];
  for (const [req, status] of cases) {
    const response = await POST(req);
    assert.equal(response.status, status);
    privateResponse(response);
  }
  assert.equal(writes.length, 0);
});

test("review intake enforces the byte cap on ASCII, multibyte, and chunked data", async () => {
  for (const body of [
    "x".repeat(501),
    JSON.stringify({ scanId: "scan-1", findingId: "finding_1", extra: "🌐".repeat(130) }),
    split("x".repeat(501), 100),
  ]) {
    const response = await POST(request(body));
    assert.equal(response.status, 413);
    privateResponse(response);
  }
  for (const body of ["null", "[]", "{bad", new Uint8Array([0xff, 0xfe])]) {
    assert.equal((await POST(request(body))).status, 400);
  }
  assert.equal(writes.length, 0);
});

test("valid streamed UTF-8 JSON still creates a planning-only review", async () => {
  const payload = JSON.stringify({
    scanId: "scan-1", findingId: "finding_1", context: "ملاحظة",
  });
  const bytes = new TextEncoder().encode(payload);
  const arabic = bytes.indexOf(0xd9);
  assert.ok(arabic > 0);
  const response = await POST(request(split(payload, arabic + 1), {
    "Content-Type": "application/json; charset=utf-8",
  }));
  assert.equal(response.status, 201);
  privateResponse(response);
  const result = await response.json();
  assert.equal(result.executionEnabled, false);
  assert.equal(result.approved, false);
  assert.equal(result.creditsCharged, 0);
  assert.deepEqual(writes, [["customer-1", "scan-1", "finding_1"]]);
});


test("review upload deadline is not extended by chunks or slow upstream cancellation", async (t) => {
  const before = writes.length;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let controller;
  let cancelled = false;
  let finishCleanup;
  const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
  const body = new ReadableStream({
    start(value) {
      controller = value;
      value.enqueue(new TextEncoder().encode(valid.slice(0, 12)));
    },
    cancel() { cancelled = true; return cleanup; },
  });
  const pending = POST(request(body));
  try {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(4999);
    assert.equal(cancelled, false);
    controller.enqueue(new TextEncoder().encode(valid.slice(12)));
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1);
    const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
    assert.equal(cancelled, true);
    assert.ok(response, "deadline must not await upstream cancellation");
    assert.equal(response.status, 408);
    assert.deepEqual(await response.json(), { code: "invalid_request" });
    privateResponse(response);
    assert.equal(body.locked, false);
    assert.equal(writes.length, before);
  } finally {
    if (!cancelled) controller.close();
    finishCleanup();
    await pending;
    t.mock.timers.reset();
  }
});

test("review rejects malformed and oversized streams without awaiting cancellation", async () => {
  const before = writes.length;
  for (const [bytes, status] of [[new Uint8Array([0xff]), 400], [new Uint8Array(501), 413]]) {
    let controller;
    let cancelled = false;
    let finishCleanup;
    const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
    const body = new ReadableStream({
      start(value) { controller = value; value.enqueue(bytes); },
      cancel() { cancelled = true; return cleanup; },
    });
    const pending = POST(request(body));
    try {
      const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
      assert.equal(cancelled, true);
      assert.ok(response, "invalid stream must not await upstream cancellation");
      assert.equal(response.status, status);
      privateResponse(response);
      assert.equal(body.locked, false);
      assert.equal(writes.length, before);
    } finally {
      if (!cancelled) controller.close();
      finishCleanup();
      await pending;
    }
  }
});

test("completed review clears its deadline without changing planning-only behavior", async (t) => {
  const before = writes.length;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const req = request(split(valid, 10));
    const response = await POST(req);
    assert.equal(response.status, 201);
    privateResponse(response);
    const result = await response.json();
    assert.equal(result.executionEnabled, false);
    assert.equal(result.approved, false);
    assert.equal(result.creditsCharged, 0);
    assert.equal(req.body.locked, false);
    t.mock.timers.tick(5000);
    assert.equal(writes.length, before + 1);
    assert.deepEqual(writes.at(-1), ["customer-1", "scan-1", "finding_1"]);
  } finally {
    t.mock.timers.reset();
  }
});

test("early review rejection cancels unread uploads without awaiting transport cleanup", async () => {
  const before = writes.length;
  const cases = [
    { outage: true, status: 503, payload: { code: "temporarily_unavailable" } },
    { anonymous: true, status: 401, payload: { code: "sign_in", error: "Sign in is required." } },
    { headers: { Origin: "https://foreign.test" }, status: 403, payload: { code: "invalid_origin", error: "Invalid request origin." } },
    { headers: { Origin: "" }, status: 403, payload: { code: "invalid_origin", error: "Invalid request origin." } },
    { headers: { "Content-Type": "text/plain" }, status: 415, payload: { code: "invalid_request", error: "JSON is required." } },
    { headers: { "Content-Length": "01" }, status: 400, payload: { code: "invalid_request" } },
    { headers: { "Content-Length": "501" }, status: 413, payload: { code: "invalid_request" } },
  ];
  for (const entry of cases) {
    let pulls = 0;
    let cancelled = false;
    let finishCleanup;
    const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
    const body = new ReadableStream({
      pull() { pulls++; },
      cancel() { cancelled = true; return cleanup; },
    }, { highWaterMark: 0 });
    identityUnavailable = Boolean(entry.outage);
    user = entry.anonymous ? null : { userId: "customer-1" };
    const req = request(body, entry.headers);
    const guarded = entry.outage || entry.anonymous ? new Proxy(req, {
      get(target, property) {
        if (property === "headers" || property === "url") {
          throw new Error("rejected identity must not inspect request metadata");
        }
        return Reflect.get(target, property, target);
      },
    }) : req;
    const pending = POST(guarded);
    try {
      const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
      assert.ok(response, "early rejection must not await upstream cancellation");
      assert.equal(response.status, entry.status);
      assert.deepEqual(await response.json(), entry.payload);
      privateResponse(response);
      assert.equal(cancelled, true);
      assert.equal(pulls, 0);
      assert.equal(body.locked, false);
      assert.equal(writes.length, before);
    } finally {
      identityUnavailable = false;
      user = { userId: "customer-1" };
      finishCleanup();
      await pending;
    }
  }
  const response = await POST(request());
  assert.equal(response.status, 201);
  privateResponse(response);
  const result = await response.json();
  assert.equal(result.executionEnabled, false);
  assert.equal(result.approved, false);
  assert.equal(result.creditsCharged, 0);
  assert.equal(writes.length, before + 1);
  assert.deepEqual(writes.at(-1), ["customer-1", "scan-1", "finding_1"]);
});

test("new and repeated human review responses expose only the planning contract", async () => {
  const before = writes.length;
  try {
    for (const repeated of [false, true]) {
      alreadyRequested = repeated;
      const response = await POST(request());
      assert.equal(response.status, repeated ? 200 : 201);
      privateResponse(response);
      assert.deepEqual(await response.json(), {
        request: {
          id: "review-1", findingId: "finding_1", status: "review_requested",
          createdAt: "2026-11-30 00:00:00",
        },
        alreadyRequested: repeated,
        executionEnabled: false, approved: false, creditsCharged: 0,
      });
    }
    assert.equal(writes.length, before + 2);
  } finally {
    alreadyRequested = false;
  }
});
