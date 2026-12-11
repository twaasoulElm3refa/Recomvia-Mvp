import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync("app/api/projects/rename/route.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

let authenticated = true;
let identityError = null;
const writes = [];
const loaded = { exports: {} };
new Function("require", "module", "exports", compiled)((name) => {
  if (name === "@/app/auth") return {
    getAuthenticatedUser: async () => {
      if (identityError) throw identityError;
      return authenticated ? { userId: "owner" } : null;
    },
  };
  if (name === "@/db/project-slots") return {
    ProjectSlotError: class ProjectSlotError extends Error {},
    renameProjectSlot: async (...args) => {
      writes.push(args);
      return {
        projectId: args[1], displayName: args[3], changed: args[2] !== args[3],
        organizationId: "private-organization",
        projectKey: "private-project-key",
        auditMetadata: { actor: "private-actor" },
        quotasReset: true,
        projectKeyUnchanged: false,
      };
    },
  };
  throw new Error("Unexpected import " + name);
}, loaded, loaded.exports);
const { POST } = loaded.exports;
const validData = { projectId: "project-one", expectedName: "Old name", displayName: "New name" };
const valid = JSON.stringify(validData);
function request(body = valid, headers = {}) {
  return new Request("https://recomvia.test/api/projects/rename", {
    method: "POST",
    headers: { Origin: "https://recomvia.test", "Content-Type": "application/json", ...headers },
    body,
  });
}

test("project renaming rejects unauthenticated and off-origin requests without writes", async () => {
  authenticated = false;
  const unauthenticated = await POST(request());
  assert.equal(unauthenticated.status, 401);
  authenticated = true;
  const foreign = await POST(request(valid, { Origin: "https://evil.example" }));
  assert.equal(foreign.status, 403);
  for (const response of [unauthenticated, foreign]) {
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal(writes.length, 0);
});

test("project rename rejects JSON lookalikes and invalid declared lengths", async () => {
  for (const [req, status] of [
    [request(valid, { "Content-Type": "text/plain" }), 415],
    [request(valid, { "Content-Type": "application/jsonp" }), 415],
    [request(valid, { "Content-Length": "-1" }), 400],
    [request(valid, { "Content-Length": "Infinity" }), 400],
    [request(valid, { "Content-Length": "2049" }), 413],
  ]) {
    const response = await POST(req);
    assert.equal(response.status, status);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  assert.equal(writes.length, 0);
});

test("project rename counts streamed UTF-8 bytes before any database write", async () => {
  for (const body of [
    "x".repeat(2049),
    JSON.stringify({ ...validData, displayName: "🌐".repeat(520) }),
  ]) {
    const response = await POST(request(body));
    assert.equal(response.status, 413);
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  }
  for (const body of ["null", "[]", "123", "{broken"]) {
    assert.equal((await POST(request(body))).status, 400);
  }
  assert.equal(writes.length, 0);
});

test("valid Arabic Unicode labels keep their original rename contract", async () => {
  const expectedName = "م".repeat(160);
  const displayName = "ع".repeat(80);
  const response = await POST(request(JSON.stringify({
    projectId: "project-one", expectedName, displayName,
  }), { "Content-Type": "application/json; charset=utf-8" }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    projectId: "project-one", displayName, changed: true,
    projectKeyUnchanged: true, quotasReset: false,
  });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0], [{ userId: "owner" }, "project-one", expectedName, displayName]);
});

test("project rename blocks bidirectional formatting controls before database writes", async () => {
  const before = writes.length;
  const controls = [
    ["Arabic letter mark", "\u061c"],
    ["left-to-right mark", "\u200e"],
    ["right-to-left mark", "\u200f"],
    ["left-to-right embedding", "\u202a"],
    ["right-to-left override", "\u202e"],
    ["pop directional formatting", "\u202c"],
    ["left-to-right isolate", "\u2066"],
    ["pop directional isolate", "\u2069"],
  ];
  for (const [description, mark] of controls) {
    const response = await POST(request(JSON.stringify({
      ...validData, displayName: "مشروع " + mark + " جديد",
    })));
    assert.equal(response.status, 400, description);
    assert.equal(response.headers.get("Cache-Control"), "no-store", description);
    assert.equal(writes.length, before, description);
  }
});

test("project rename preserves ordinary mixed Arabic and Latin names", async () => {
  const before = writes.length;
  const displayName = "موقع Recomvia - الرياض";
  const response = await POST(request(JSON.stringify({ ...validData, displayName })));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).displayName, displayName);
  assert.equal(writes.length, before + 1);
  assert.deepEqual(writes.at(-1), [
    { userId: "owner" }, validData.projectId, validData.expectedName, displayName,
  ]);
});


function streamRequest(body) {
  return new Request("https://recomvia.test/api/projects/rename", {
    method: "POST", duplex: "half", body,
    headers: { Origin: "https://recomvia.test", "Content-Type": "application/json" },
  });
}

test("project rename upload deadline is not extended by partial chunks or slow cancellation", async (t) => {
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
  const pending = POST(streamRequest(body));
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
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(body.locked, false);
    assert.equal(writes.length, before);
  } finally {
    if (!cancelled) controller.close();
    finishCleanup();
    await pending;
    t.mock.timers.reset();
  }
});

test("project rename rejects malformed and oversized streams without waiting for cleanup", async () => {
  const before = writes.length;
  for (const [bytes, status] of [[new Uint8Array([0xff]), 400], [new Uint8Array(2049), 413]]) {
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
      assert.ok(response, "invalid upload must not await upstream cancellation");
      assert.equal(response.status, status);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(body.locked, false);
      assert.equal(writes.length, before);
    } finally {
      if (!cancelled) controller.close();
      finishCleanup();
      await pending;
    }
  }
});

test("completed Arabic project rename clears its deadline and preserves mutation contract", async (t) => {
  const before = writes.length;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const displayName = "مشروع جديد";
    const req = request(JSON.stringify({ ...validData, displayName }));
    const response = await POST(req);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      projectId: validData.projectId, displayName, changed: true,
      projectKeyUnchanged: true, quotasReset: false,
    });
    assert.equal(req.body.locked, false);
    t.mock.timers.tick(5000);
    assert.equal(writes.length, before + 1);
    assert.deepEqual(writes.at(-1), [{ userId: "owner" }, validData.projectId, validData.expectedName, displayName]);
  } finally {
    t.mock.timers.reset();
  }
});

test("project rename fails closed during identity outages and recovers without changing the rename contract", async () => {
  const before = writes.length;
  const req = request();
  identityError = new Error("private authentication diagnostic");
  try {
    const response = await POST(req);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { code: "temporarily_unavailable" });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(writes.length, before);
  } finally {
    identityError = null;
  }
  const displayName = "مشروع Recomvia";
  const recovered = await POST(request(JSON.stringify({ ...validData, displayName })));
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), {
    projectId: validData.projectId, displayName, changed: true,
    projectKeyUnchanged: true, quotasReset: false,
  });
  assert.equal(writes.length, before + 1);
  assert.deepEqual(writes.at(-1), [{ userId: "owner" }, validData.projectId, validData.expectedName, displayName]);
});

test("project rename cancels header-rejected uploads without reading or waiting for cleanup", async () => {
  const before = writes.length;
  for (const [headers, status, code] of [
    [{ Origin: "https://evil.example" }, 403, "invalid_origin"],
    [{ "Content-Type": "application/jsonp" }, 415, "invalid_request"],
    [{ "Content-Length": "01" }, 400, "invalid_request"],
    [{ "Content-Length": "2049" }, 413, "invalid_request"],
  ]) {
    let reads = 0;
    let cancelled = false;
    let finishCleanup;
    const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
    const body = new ReadableStream({
      pull() { reads += 1; },
      cancel() { cancelled = true; return cleanup; },
    }, { highWaterMark: 0 });
    const req = new Request("https://recomvia.test/api/projects/rename", {
      method: "POST", duplex: "half", body,
      headers: { Origin: "https://recomvia.test", "Content-Type": "application/json", ...headers },
    });
    const pending = POST(req);
    try {
      const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
      assert.ok(response, "header rejection must not wait for cancellation");
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { code });
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(cancelled, true);
      assert.equal(reads, 0);
      assert.equal(writes.length, before);
    } finally {
      finishCleanup();
      await pending;
    }
  }
});

test("project rename suppresses cancellation diagnostics and preserves Arabic labels and quotas", async () => {
  const before = writes.length;
  const body = new ReadableStream({
    cancel() { return Promise.reject(new Error("private transport diagnostic")); },
  }, { highWaterMark: 0 });
  const req = new Request("https://recomvia.test/api/projects/rename", {
    method: "POST", duplex: "half", body,
    headers: { Origin: "https://recomvia.test", "Content-Type": "text/plain" },
  });
  const rejected = await POST(req);
  assert.equal(rejected.status, 415);
  assert.deepEqual(await rejected.json(), { code: "invalid_request" });
  assert.equal(writes.length, before);
  const displayName = "مشروع الرياض";
  const recovered = await POST(request(JSON.stringify({ ...validData, displayName })));
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), {
    projectId: validData.projectId, displayName, changed: true,
    projectKeyUnchanged: true, quotasReset: false,
  });
  assert.equal(writes.length, before + 1);
  assert.deepEqual(writes.at(-1), [{ userId: "owner" }, validData.projectId, validData.expectedName, displayName]);
});

test("project rename cancels authentication-rejected uploads without reading or waiting for cleanup", async () => {
  const before = writes.length;
  for (const [outage, status, code] of [
    [false, 401, "sign_in"],
    [true, 503, "temporarily_unavailable"],
  ]) {
    authenticated = false;
    identityError = outage ? new Error("private authentication diagnostic") : null;
    let reads = 0;
    let cancelled = false;
    let finishCleanup;
    const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
    const body = new ReadableStream({
      pull() { reads += 1; },
      cancel() { cancelled = true; return cleanup; },
    }, { highWaterMark: 0 });
    const pending = POST(streamRequest(body));
    try {
      const response = await Promise.race([pending, new Promise((resolve) => setImmediate(() => resolve(null)))]);
      assert.ok(response, "authentication rejection must not wait for cancellation");
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { code });
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(cancelled, true);
      assert.equal(reads, 0);
      assert.equal(writes.length, before);
    } finally {
      finishCleanup();
      authenticated = true;
      identityError = null;
      await pending;
    }
  }
  const displayName = "مشروع جديد";
  const recovered = await POST(request(JSON.stringify({ ...validData, displayName })));
  assert.equal(recovered.status, 200);
  assert.deepEqual(await recovered.json(), {
    projectId: validData.projectId, displayName, changed: true,
    projectKeyUnchanged: true, quotasReset: false,
  });
  assert.equal(writes.length, before + 1);
});

test("project rename keeps authentication rejection private when transport cancellation fails", async () => {
  const before = writes.length;
  authenticated = false;
  try {
    const body = new ReadableStream({
      cancel() { return Promise.reject(new Error("private transport diagnostic")); },
    }, { highWaterMark: 0 });
    const response = await POST(streamRequest(body));
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { code: "sign_in" });
    assert.equal(writes.length, before);
  } finally {
    authenticated = true;
  }
});

test("project rename never exposes internal fields for changed or unchanged labels", async () => {
  const before = writes.length;
  for (const changed of [true, false]) {
    const displayName = changed ? "مشروع الرياض" : validData.expectedName;
    const response = await POST(request(JSON.stringify({ ...validData, displayName })));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.deepEqual(await response.json(), {
      projectId: validData.projectId, displayName, changed,
      projectKeyUnchanged: true, quotasReset: false,
    });
    assert.deepEqual(writes.at(-1), [
      { userId: "owner" }, validData.projectId, validData.expectedName, displayName,
    ]);
  }
  assert.equal(writes.length, before + 2);
});

test("project rename rejects raw edge controls and embedded C1 or line separators", async () => {
  const before = writes.length;
  for (const displayName of [
    "\tNew name", "New name\n", "\rNew name", "New name\u0085",
    "New\u009f name", "\u2028New name", "New\u2029name",
  ]) {
    const response = await POST(request(JSON.stringify({ ...validData, displayName })));
    assert.equal(response.status, 400, JSON.stringify(displayName));
    assert.deepEqual(await response.json(), { code: "invalid_request" });
    assert.equal(writes.length, before);
  }
});

test("a legacy malformed expected label can still be replaced by a clean multilingual name", async () => {
  const before = writes.length;
  const expectedName = "Old\u009f name";
  const response = await POST(request(JSON.stringify({
    ...validData, expectedName, displayName: "  مشروع می\u200cروم  ",
  })));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).displayName, "مشروع می\u200cروم");
  assert.equal(writes.length, before + 1);
  assert.deepEqual(writes.at(-1), [{ userId: "owner" }, validData.projectId, expectedName, "مشروع می\u200cروم"]);
});

test("project rename rejects escaped lone Unicode surrogates before storage", async () => {
  const before = writes.length;
  for (const displayName of ["New \uD800 name", "New \uDC00 name", "\uD800\uD800", "Name\uDFFF"]) {
    const response = await POST(request(JSON.stringify({ ...validData, displayName })));
    assert.equal(response.status, 400, JSON.stringify(displayName));
    assert.deepEqual(await response.json(), { code: "invalid_request" });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(writes.length, before);
  }
});

test("project rename preserves valid supplementary Unicode and NFC labels", async () => {
  const before = writes.length;
  const displayName = "مشروع 🌐 Cafe\u0301";
  const normalized = displayName.normalize("NFC");
  const response = await POST(request(JSON.stringify({ ...validData, displayName })));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).displayName, normalized);
  assert.equal(writes.length, before + 1);
  assert.deepEqual(writes.at(-1), [{ userId: "owner" }, validData.projectId, validData.expectedName, normalized]);
});
