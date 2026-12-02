import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync("app/api/monitoring/control/route.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
let authenticated = true;
let authFailure = null;
let changes = 0;
let entitlements = 0;
const loaded = { exports: {} };
new Function("require", "module", "exports", compiled)((name) => {
  if (name === "@/app/auth") return {
    getAuthenticatedUser: async () => {
      if (authFailure) throw authFailure;
      return authenticated ? { userId: "owner" } : null;
    },
  };
  if (name === "@/db/product") return {
    getEntitlementForUser: async () => { entitlements++; return { canMonitor: true }; },
  };
  if (name === "@/db/monitoring-controls") return {
    MonitoringControlError: class MonitoringControlError extends Error {},
    setMonitoringScheduleState: async (_userId, scheduleId, action) => {
      changes++;
      return {
        state: action === "pause" ? "paused" : "active",
        nextRunAt: "2026-12-01 09:00:00",
        changed: action === "pause",
        scheduleId: `unexpected-${scheduleId}`,
        organizationId: "private-organization",
        leaseUntil: "private-lease",
        targetJson: "private-target",
        scanStarted: true,
      };
    },
  };
  throw new Error("Unexpected import " + name);
}, loaded, loaded.exports);
const { POST } = loaded.exports;
const valid = JSON.stringify({ scheduleId: "schedule_1", action: "pause" });
const request = (body = valid, headers = {}) => new Request("https://recomvia.test/api/monitoring/control", {
  method: "POST", body,
  headers: { Origin: "https://recomvia.test", "Content-Type": "application/json", ...headers },
});

test("monitor controls require authentication and same origin", async () => {
  authenticated = false;
  assert.equal((await POST(request())).status, 401);
  authenticated = true;
  assert.equal((await POST(request(valid, { Origin: "https://evil.test" }))).status, 403);
  assert.equal(changes, 0);
});

test("monitor controls reject JSON lookalikes and malformed lengths", async () => {
  for (const [req, status] of [
    [request(valid, { "Content-Type": "application/jsonp" }), 415],
    [request(valid, { "Content-Type": "text/plain" }), 415],
    [request(valid, { "Content-Length": "-1" }), 400],
    [request(valid, { "Content-Length": "Infinity" }), 400],
    [request(valid, { "Content-Length": "301" }), 413],
  ]) {
    const response = await POST(req);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal(changes, 0);
  assert.equal(entitlements, 0);
});

test("monitor controls enforce streamed UTF-8 byte limits before writes", async () => {
  for (const body of ["x".repeat(301), JSON.stringify({ scheduleId: "🌐".repeat(90), action: "pause" })]) {
    assert.equal((await POST(request(body))).status, 413);
  }
  for (const body of ["null", "[]", "{bad"]) {
    assert.equal((await POST(request(body))).status, 400);
  }
  assert.equal(changes, 0);
});

test("valid charset JSON still invokes the existing schedule control once", async () => {
  const response = await POST(request(valid, { "Content-Type": "application/json; charset=utf-8" }));
  assert.equal(response.status, 200);
  assert.equal(changes, 1);
  assert.equal(entitlements, 0);
});


function streamRequest(body) {
  return new Request("https://recomvia.test/api/monitoring/control", {
    method: "POST", duplex: "half", body,
    headers: { Origin: "https://recomvia.test", "Content-Type": "application/json" },
  });
}

test("monitor control upload deadline covers partial chunks and slow cancellation before any schedule changes", async (t) => {
  const before = [changes, entitlements];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let controller;
  let cancelled = false;
  let finishCleanup;
  const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
  const body = new ReadableStream({
    start(value) {
      controller = value;
      value.enqueue(new TextEncoder().encode('{"scheduleId":'));
    },
    cancel() { cancelled = true; return cleanup; },
  });
  const pending = POST(streamRequest(body));
  try {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(4999);
    assert.equal(cancelled, false);
    controller.enqueue(new TextEncoder().encode('"schedule_1","action":"resume"}'));
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1);
    const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
    assert.equal(cancelled, true);
    assert.ok(response, "deadline must not await upstream cancellation");
    assert.equal(response.status, 408);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(body.locked, false);
    assert.deepEqual([changes, entitlements], before);
  } finally {
    if (!cancelled) controller.close();
    finishCleanup();
    await pending;
    t.mock.timers.reset();
  }
});

test("monitor control cancels malformed UTF-8 and oversized uploads without awaiting cleanup", async () => {
  const before = [changes, entitlements];
  for (const [bytes, status] of [[new Uint8Array([0xff]), 400], [new Uint8Array(301), 413]]) {
    let controller;
    let cancelled = false;
    let finishCleanup;
    const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
    const body = new ReadableStream({
      start(value) { controller = value; value.enqueue(bytes); },
      cancel() { cancelled = true; return cleanup; },
    });
    const pending = POST(streamRequest(body));
    try {
      const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
      assert.equal(cancelled, true);
      assert.ok(response, "rejected upload must not await upstream cancellation");
      assert.equal(response.status, status);
      assert.equal(body.locked, false);
      assert.deepEqual([changes, entitlements], before);
    } finally {
      if (!cancelled) controller.close();
      finishCleanup();
      await pending;
    }
  }
});

test("completed streamed resume clears the deadline and invokes control without provisioning", async (t) => {
  const before = [changes, entitlements];
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"scheduleId":"schedule_1",'));
        controller.enqueue(new TextEncoder().encode('"action":"resume"}'));
        controller.close();
      },
    });
    const response = await POST(streamRequest(body));
    assert.equal(response.status, 200);
    assert.equal(body.locked, false);
    t.mock.timers.tick(5000);
    assert.deepEqual([changes, entitlements], [before[0] + 1, before[1]]);
  } finally {
    t.mock.timers.reset();
  }
});

test("monitoring identity outages fail closed for pause and resume, then recover", async () => {
  const before = [changes, entitlements];
  authFailure = new Error("private session diagnostic owner@example.test");
  try {
    for (const action of ["pause", "resume"]) {
      const req = request(JSON.stringify({ scheduleId: "schedule_1", action }));
      const response = await POST(req);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { code: "temporarily_unavailable" });
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(req.bodyUsed, true); // Cancelled, not consumed by a reader.
      assert.deepEqual([changes, entitlements], before);
    }
  } finally {
    authFailure = null;
  }
  const response = await POST(request(JSON.stringify({ scheduleId: "schedule_1", action: "resume" })));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).scanStarted, false);
  assert.deepEqual([changes, entitlements], [before[0] + 1, before[1]]);
});

test("early monitoring control rejections cancel unread uploads without waiting for cleanup", async () => {
  const before = [changes, entitlements];
  const cases = [
    { status: 503, authenticated: true, authFailure: new Error("private auth diagnostic"), headers: {} },
    { status: 401, authenticated: false, headers: {} },
    { status: 403, authenticated: true, headers: { Origin: "https://evil.test" } },
    { status: 415, authenticated: true, headers: { "Content-Type": "text/plain" } },
    { status: 400, authenticated: true, headers: { "Content-Length": "-1" } },
    { status: 413, authenticated: true, headers: { "Content-Length": "301" } },
  ];
  try {
    for (const scenario of cases) {
      authenticated = scenario.authenticated;
      authFailure = scenario.authFailure ?? null;
      let pulls = 0;
      let cancelled = false;
      let finishCleanup;
      const cleanup = new Promise((_, reject) => { finishCleanup = reject; });
      const body = new ReadableStream({
        pull() { pulls++; },
        cancel() { cancelled = true; return cleanup; },
      }, { highWaterMark: 0 });
      const req = new Request("https://recomvia.test/api/monitoring/control", {
        method: "POST", duplex: "half", body,
        headers: { Origin: "https://recomvia.test", "Content-Type": "application/json", ...scenario.headers },
      });
      const pending = POST(req);
      try {
        const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
        assert.ok(response, "early rejection must not await upstream cancellation");
        assert.equal(response.status, scenario.status);
        assert.equal(response.headers.get("Cache-Control"), "no-store");
        assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
        assert.equal(cancelled, true);
        assert.equal(pulls, 0);
        assert.equal(body.locked, false);
        assert.deepEqual([changes, entitlements], before);
      } finally {
        if (cancelled) finishCleanup(new Error("transport cleanup failed"));
        await pending;
      }
    }
  } finally {
    authenticated = true;
    authFailure = null;
  }
  assert.equal((await POST(request())).status, 200);
  assert.deepEqual([changes, entitlements], [before[0] + 1, before[1]]);
});


test("monitoring control exposes only its customer contract for pause and resume", async () => {
  const before = changes;
  for (const [action, state, changed] of [["pause", "paused", true], ["resume", "active", false]]) {
    const response = await POST(request(JSON.stringify({ scheduleId: "schedule_1", action })));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.deepEqual(await response.json(), {
      scheduleId: "schedule_1", state, nextRunAt: "2026-12-01 09:00:00", changed, scanStarted: false,
    });
  }
  assert.equal(changes, before + 2);
});

test("monitoring confirmation identifies the requested schedule, not an internal storage field", async () => {
  for (const scheduleId of ["schedule_1", "schedule_2"]) {
    const response = await POST(request(JSON.stringify({ scheduleId, action: "pause" })));
    assert.equal(response.status, 200);
    assert.equal((await response.json()).scheduleId, scheduleId);
  }
});
