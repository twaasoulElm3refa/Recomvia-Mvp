import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

const source = readFileSync(resolve("app/api/support/tickets/route.ts"), "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  fileName: "app/api/support/tickets/route.ts",
}).outputText;
const created = [];
class MockSupportRateLimitError extends Error {}
let simulateRateLimit = false;
let authenticatedUser = null;
let identityUnavailable = false;
const compiledModule = { exports: {} };
new Function("require", "module", "exports", compiled)((name) => {
  if (name === "@/app/auth") return { getAuthenticatedUser: async () => {
    if (identityUnavailable) throw new Error("private identity diagnostics");
    return authenticatedUser;
  } };
  if (name === "@/db/support") return { SupportRateLimitError: MockSupportRateLimitError, createSupportTicket: async (ticket) => { if (simulateRateLimit) throw new MockSupportRateLimitError(); created.push(ticket); } };
  throw new Error("Unexpected dependency: " + name);
}, compiledModule, compiledModule.exports);
const { POST } = compiledModule.exports;
const request = (body, extraHeaders = {}) => new Request("https://recomvia.test/api/support/tickets", {
  method: "POST", headers: { "content-type": "application/json", Origin: "https://recomvia.test", ...extraHeaders }, body,
});

test("support rejects invalid JSON shapes without creating tickets", async () => {
  for (const body of ["null", "[]", "42", "\"text\"", "{bad"]) {
    const response = await POST(request(body));
    assert.equal(response.status, 400, body);
    assert.deepEqual(await response.json(), { error: "Invalid request body." });
  }
  assert.equal(created.length, 0);
});

test("support requires a trustworthy same-origin request before creating tickets", async () => {
  const valid = JSON.stringify({ name: "Test Sender", email: "sender@example.org", question: "I need help with a report" });
  const before = created.length;
  const withoutOrigin = new Request("https://recomvia.test/api/support/tickets", {
    method: "POST", headers: { "content-type": "application/json" }, body: valid,
  });
  for (const [caseName, submission] of [
    ["missing", withoutOrigin],
    ["blank", request(valid, { Origin: "" })],
    ["opaque", request(valid, { Origin: "null" })],
    ["external", request(valid, { Origin: "https://another.example" })],
  ]) {
    const response = await POST(submission);
    assert.equal(response.status, 403, caseName);
    assert.equal(response.headers.get("Cache-Control"), "no-store", caseName);
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff", caseName);
    assert.equal(created.length, before, caseName);
  }
  const invalidType = await POST(request(valid, { "content-type": "text/plain" }));
  assert.equal(invalidType.status, 415);
  const jsonp = await POST(request(valid, { "content-type": "application/jsonp" }));
  assert.equal(jsonp.status, 415);
  assert.equal(created.length, 0);
});

test("support rejects oversized payloads before database writes", async () => {
  const valid = JSON.stringify({ name: "Test Sender", email: "sender@example.org", question: "I need help with a report" });
  const declared = await POST(request(valid, { "Content-Length": "16385" }));
  assert.equal(declared.status, 413);
  const streamed = await POST(request("x".repeat(16_385)));
  assert.equal(streamed.status, 413);
  assert.equal(streamed.headers.get("Cache-Control"), "no-store");
  assert.equal(created.length, 0);
});

test("support validates fields and honeypot before writing", async () => {
  const valid = { name: "Test Sender", email: "sender@example.org", question: "I need help with a report", pageUrl: "/contact" };
  for (const body of [{ ...valid, companyWebsite: "bot.example" }, { ...valid, question: "" }, { ...valid, email: "invalid" }]) {
    const response = await POST(request(JSON.stringify(body)));
    assert.equal(response.status, 400);
  }
  assert.equal(created.length, 0);
});

test("support creates one trackable ticket for a valid request", async () => {
  const valid = { name: "Test Sender", email: "SENDER@example.org", question: "I need help with a report", pageUrl: "/contact" };
  const response = await POST(request(JSON.stringify(valid)));
  assert.equal(response.status, 201);
  const body = await response.json();
  assert.match(body.reference, /^RCV-/);
  assert.match(body.accessKey, /^[a-f0-9]{36}$/);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(created.length, 1);
  assert.equal(created[0].requesterEmail, "sender@example.org");
  assert.equal(created[0].accessKeyHash.length, 64);
  assert.equal(created[0].question, valid.question);
});

test("support responds 429 without exposing database errors when hourly limit is reached", async () => {
  simulateRateLimit = true;
  try {
    const response = await POST(request(JSON.stringify({
      name: "Test Sender", email: "sender@example.org", question: "Please help with this report",
    })));
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("Retry-After"), "3600");
    assert.deepEqual(await response.json(), {
      error: "Too many requests. Please try again later.", code: "rate_limited",
    });
    assert.equal(created.length, 1);
  } finally {
    simulateRateLimit = false;
  }
});


test("support rejects malformed declared lengths before creating tickets", async () => {
  const body = JSON.stringify({ name: "Test Sender", email: "sender@example.org", question: "Please help with this report" });
  const before = created.length;
  for (const value of ["-1", "Infinity", "NaN", "1e3", "16.0", "01", ""]) {
    const response = await POST(request(body, { "Content-Length": value }));
    assert.equal(response.status, 400, value);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
  }
  assert.equal(created.length, before);
});

test("support rejects invalid UTF-8 but preserves streamed Arabic text", async () => {
  const before = created.length;
  const invalid = await POST(request(new Uint8Array([0x7b, 0x22, 0x71, 0x22, 0x3a, 0x22, 0xff, 0x22, 0x7d])));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(created.length, before);

  const input = {
    name: "مستخدم عربي",
    email: "arabic@example.org",
    question: "أحتاج مساعدة في قراءة التقرير الخاص بموقعي",
  };
  const encoded = new TextEncoder().encode(JSON.stringify(input));
  const firstArabicByte = encoded.findIndex((byte) => byte >= 0x80);
  assert.ok(firstArabicByte >= 0);
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(encoded.slice(0, firstArabicByte + 1));
      controller.enqueue(encoded.slice(firstArabicByte + 1));
      controller.close();
    },
  });
  const response = await POST(new Request("https://recomvia.test/api/support/tickets", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://recomvia.test" },
    body: stream,
    duplex: "half",
  }));
  assert.equal(response.status, 201);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(created.length, before + 1);
  assert.equal(created.at(-1).requesterName, input.name);
  assert.equal(created.at(-1).question, input.question);
});

test("support source links stay on the app origin even for backslash or absolute URL tricks", async () => {
  const base = created.length;
  const input = {
    name: "Test Sender", email: "sender@example.org",
    question: "Please help me understand this report",
  };
  const unsafeSources = [
    "//evil.example/phishing",
    "/\\\\evil.example/phishing",
    "https://evil.example/phishing",
    "https://recomvia.test//evil.example/phishing",
    "/safe/..//evil.example/phishing",
    "/safe/%2e%2e//evil.example/phishing",
    "javascript:alert(1)",
    "contact", // Relative links without a leading slash are not accepted.
  ];
  for (const pageUrl of unsafeSources) {
    const response = await POST(request(JSON.stringify({ ...input, pageUrl })));
    assert.equal(response.status, 201, pageUrl);
    assert.equal(created.at(-1).pageUrl, "", pageUrl);
  }

  for (const [pageUrl, expected] of [
    ["/ar/contact?from=help", "/ar/contact"],
    ["https://recomvia.test/blog?from=faq#section", "/blog"],
    ["/ar/contact?token=private-example&email=user%40example.org#secret", "/ar/contact"],
    ["/dashboard/reports/123?redirect=https%3A%2F%2Fexample.invalid", "/dashboard/reports/123"],
  ]) {
    const response = await POST(request(JSON.stringify({ ...input, pageUrl })));
    assert.equal(response.status, 201, pageUrl);
    assert.equal(created.at(-1).pageUrl, expected);
    assert.equal(new URL(expected, "https://recomvia.test").origin, "https://recomvia.test");
  }
  assert.equal(created.length, base + unsafeSources.length + 4);
});


test("support rejects invisible controls and bidi overrides before storing user-submitted text", async () => {
  const before = created.length;
  const valid = {
    name: "Test Sender", email: "sender@example.org",
    question: "Please explain the findings in my report.",
  };
  const invalid = [
    ["name", "Test\u0000 Sender"],
    ["name", "Test\nSender"],
    ["name", "Test\u202eSender"],
    ["name", "Test\u061cSender"],
    ["name", "Test\u200eSender"],
    ["name", "Test\u200fSender"],
    ["email", "sender\u2066@example.org"],
    ["email", "sender\u200f@example.org"],
    ["question", "Please\u0007 explain the findings."],
    ["question", "Please\u202e explain the findings."],
    ["question", "Please\u2069 explain the findings."],
    ["question", "Please\u061c explain the findings."],
    ["question", "Please\u200e explain the findings."],
    ["question", "Please\u200f explain the findings."],
  ];
  for (const [field, value] of invalid) {
    const response = await POST(request(JSON.stringify({ ...valid, [field]: value })));
    assert.equal(response.status, 400, field + ": " + JSON.stringify(value));
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(created.length, before, "invalid text must never create a ticket");
  }
});

test("support still stores legitimate multiline Arabic questions without altering wording", async () => {
  const input = {
    name: "عميل عربي",
    email: "arabic-multiline@example.org",
    question: "أحتاج مساعدة في التقرير.\nهل يمكن توضيح النتائج بالإنجليزية أيضًا؟",
  };
  const response = await POST(request(JSON.stringify(input)));
  assert.equal(response.status, 201);
  assert.equal(created.at(-1).requesterName, input.name);
  assert.equal(created.at(-1).question, input.question);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
});

test("support rejects undeliverable or header-like email addresses before creating tickets", async () => {
  const before = created.length;
  const base = { name: "Support Contact", question: "Please clarify the report findings." };
  for (const email of [
    "name@example.org,evil", "name;other@example.org", "name@example..org",
    "name@-example.org", "name@example-.org", "name@exa_mple.org",
    ".name@example.org", "name.@example.org", "na..me@example.org",
    "name@example.org.", "name@one@example.org",
  ]) {
    const response = await POST(request(JSON.stringify({ ...base, email })));
    assert.equal(response.status, 400, email);
    assert.equal(response.headers.get("Cache-Control"), "no-store", email);
    assert.equal(created.length, before, email);
  }
});

test("support preserves valid plus-addressing, subdomains and Arabic names", async () => {
  const before = created.length;
  const response = await POST(request(JSON.stringify({
    name: "عميل عربي",
    email: "Account+Report@Sub.Example.org",
    question: "أرجو توضيح نتائج تقريري بالتفصيل",
  })));
  assert.equal(response.status, 201);
  assert.equal(created.length, before + 1);
  assert.equal(created.at(-1).requesterEmail, "account+report@sub.example.org");
});

test("support enforces one upload deadline before creating a ticket", async (t) => {
  const before = created.length;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let controller;
  let cancelled = false;
  let finishCleanup;
  const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
  const body = new ReadableStream({
    start(value) {
      controller = value;
      value.enqueue(new TextEncoder().encode('{"name":"Test Sender",'));
    },
    cancel() {
      cancelled = true;
      return cleanup;
    },
  });
  const pending = POST(new Request("https://recomvia.test/api/support/tickets", {
    method: "POST", body, duplex: "half",
    headers: { Origin: "https://recomvia.test", "Content-Type": "application/json" },
  }));
  try {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(4999);
    assert.equal(cancelled, false);
    controller.enqueue(new TextEncoder().encode('"email":"sender@example.org","question":"Please explain this report"}'));
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1);
    const response = await Promise.race([
      pending,
      new Promise((resolve) => setImmediate(() => resolve(null))),
    ]);
    assert.equal(cancelled, true);
    assert.ok(response, "deadline must not wait for upstream cleanup");
    assert.equal(response.status, 408);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(body.locked, false);
    assert.equal(created.length, before);
  } finally {
    if (!cancelled) controller.close();
    finishCleanup();
    await pending;
    t.mock.timers.reset();
  }
});

test("support cancels invalid and oversized streams without waiting for cleanup", async () => {
  const before = created.length;
  for (const [bytes, status] of [
    [new Uint8Array([0xff]), 400],
    [new Uint8Array(16_385), 413],
  ]) {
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
    const pending = POST(new Request("https://recomvia.test/api/support/tickets", {
      method: "POST", body, duplex: "half",
      headers: { Origin: "https://recomvia.test", "Content-Type": "application/json" },
    }));
    try {
      const response = await Promise.race([
        pending,
        new Promise((resolve) => setImmediate(() => resolve(null))),
      ]);
      assert.equal(cancelled, true);
      assert.ok(response, "rejection must not wait for upstream cleanup");
      assert.equal(response.status, status);
      assert.equal(body.locked, false);
      assert.equal(created.length, before);
    } finally {
      if (!cancelled) controller.close();
      finishCleanup();
      await pending;
    }
  }
});

test("support clears upload deadline after a valid submission", async (t) => {
  const before = created.length;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const input = { name: "عميل عربي", email: "sender@example.org", question: "أرجو توضيح نتائج التقرير" };
  try {
    const response = await POST(request(JSON.stringify(input)));
    assert.equal(response.status, 201);
    t.mock.timers.tick(5000);
    assert.equal(created.length, before + 1);
    assert.equal(created.at(-1).question, input.question);
  } finally {
    t.mock.timers.reset();
  }
});

test("support identity outage cannot create an anonymous ticket or leak diagnostics", async () => {
  const before = created.length;
  const input = { name: "عميل عربي", email: "sender@example.org", question: "أرجو توضيح report results" };
  const submit = () => POST(request(JSON.stringify(input)));
  identityUnavailable = true;
  try {
    const response = await submit();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
    assert.deepEqual(await response.json(), {
      error: "Support is temporarily unavailable. Please try again shortly.",
    });
    assert.equal(created.length, before);
    identityUnavailable = false;
    authenticatedUser = { userId: "test-user" };
    assert.equal((await submit()).status, 201);
    assert.equal(created.at(-1).authenticatedUserId, "test-user");
    assert.equal(created.at(-1).question, input.question);
    authenticatedUser = null;
    assert.equal((await submit()).status, 201);
    assert.equal(created.at(-1).authenticatedUserId, null);
    assert.equal(created.length, before + 2);
  } finally {
    identityUnavailable = false;
    authenticatedUser = null;
  }
});

test("support cancels header-rejected uploads without reading or waiting for cleanup", async () => {
  const before = created.length;
  for (const [headers, status] of [
    [{ Origin: "https://external.example" }, 403],
    [{ Origin: "" }, 403],
    [{ "Content-Type": "application/jsonp" }, 415],
    [{ "Content-Length": "01" }, 400],
    [{ "Content-Length": "16385" }, 413],
  ]) {
    let reads = 0;
    let cancels = 0;
    let finishCleanup;
    const cleanup = new Promise((resolve) => { finishCleanup = resolve; });
    const body = new ReadableStream({
      pull() { reads++; },
      cancel() { cancels++; return cleanup; },
    }, { highWaterMark: 0 });
    const pending = POST(new Request("https://recomvia.test/api/support/tickets", {
      method: "POST", body, duplex: "half",
      headers: { Origin: "https://recomvia.test", "Content-Type": "application/json", ...headers },
    }));
    try {
      const response = await Promise.race([
        pending,
        new Promise((resolve) => setImmediate(() => resolve(null))),
      ]);
      assert.ok(response, "header rejection must not wait for cleanup");
      assert.equal(response.status, status);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(reads, 0);
      assert.equal(cancels, 1);
      assert.equal(body.locked, false);
      assert.equal(created.length, before);
    } finally {
      finishCleanup();
      await pending;
    }
  }
});

test("support ignores early cancellation failure and accepts the next valid Arabic ticket", async () => {
  const before = created.length;
  const body = new ReadableStream({
    cancel() { throw new Error("private upload cleanup diagnostic"); },
  }, { highWaterMark: 0 });
  const rejected = await POST(new Request("https://recomvia.test/api/support/tickets", {
    method: "POST", body, duplex: "half",
    headers: { Origin: "https://recomvia.test", "Content-Type": "text/plain" },
  }));
  assert.equal(rejected.status, 415);
  assert.deepEqual(await rejected.json(), { error: "JSON content type required." });
  assert.equal(created.length, before);
  const input = { name: "عميل عربي", email: "sender@example.org", question: "أرجو توضيح نتائج التقرير" };
  assert.equal((await POST(request(JSON.stringify(input)))).status, 201);
  assert.equal(created.length, before + 1);
  assert.equal(created.at(-1).question, input.question);
});

test("support credential generation failures return a private retryable response without writing tickets", async (t) => {
  const before = created.length;
  const input = { name: "عميل عربي", email: "sender@example.org", question: "أرجو توضيح نتائج التقرير" };
  const submit = () => POST(request(JSON.stringify(input)));
  const originalRandom = crypto.getRandomValues.bind(crypto);
  for (const failAt of [1, 2]) {
    let calls = 0;
    const mock = t.mock.method(crypto, "getRandomValues", (array) => {
      if (++calls === failAt) throw new Error("private random generator diagnostic");
      return originalRandom(array);
    });
    try {
      const response = await submit();
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.deepEqual(await response.json(), {
        error: "Support is temporarily unavailable. Please try again shortly.",
      });
      assert.equal(created.length, before);
    } finally {
      mock.mock.restore();
    }
  }
  const digest = t.mock.method(crypto.subtle, "digest", async () => {
    throw new Error("private hash diagnostic");
  });
  try {
    const response = await submit();
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(await response.json(), {
      error: "Support is temporarily unavailable. Please try again shortly.",
    });
    assert.equal(created.length, before);
  } finally {
    digest.mock.restore();
  }
  const recovered = await submit();
  assert.equal(recovered.status, 201);
  const ticket = await recovered.json();
  assert.match(ticket.reference, /^RCV-[A-Z0-9]+-[A-F0-9]{6}$/);
  assert.match(ticket.accessKey, /^[a-f0-9]{36}$/);
  assert.equal(created.length, before + 1);
  assert.equal(created.at(-1).publicId, ticket.reference);
  assert.equal(created.at(-1).accessKeyHash.length, 64);
});


test("support validates raw controls before trimming and retains ordinary multilingual text", async () => {
  const before = created.length;
  const input = { name: "عميل عربي", email: "sender@example.org", question: "Please explain my report." };
  for (const [field, value] of [
    ["name", "\t" + input.name], ["name", input.name + "\n"],
    ["email", "\r" + input.email], ["email", input.email + "\t"],
    ["question", "\v" + input.question], ["question", input.question + "\f"],
    ...["name", "email", "question"].flatMap((field) =>
      ["\u0085", "\u009f", "\u2028", "\u2029", "\ufeff"].map((control) =>
        [field, control + input[field]])),
  ]) {
    const response = await POST(request(JSON.stringify({ ...input, [field]: value })));
    assert.equal(response.status, 400, field + ": " + JSON.stringify(value));
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(created.length, before);
  }
  const valid = { name: "  عميل می\u200cروم  ", email: "  Sender@example.org  ", question: "  أحتاج مساعدة.\n\tPlease explain my report.  " };
  const response = await POST(request(JSON.stringify(valid)));
  assert.equal(response.status, 201);
  assert.equal(created.length, before + 1);
  assert.equal(created.at(-1).requesterName, valid.name.trim());
  assert.equal(created.at(-1).requesterEmail, "sender@example.org");
  assert.equal(created.at(-1).question, valid.question.trim());
});

test("support rejects escaped lone surrogates in stored ticket text", async () => {
  const before = created.length;
  const valid = {
    name: "Test Sender", email: "sender@example.org",
    question: "Please clarify my report findings.",
  };
  for (const surrogate of ["\ud800", "\udfff"]) {
    for (const [field, value] of [
      ["name", "Test" + surrogate + " Sender"],
      ["email", "sender" + surrogate + "@example.org"],
      ["question", "Please clarify " + surrogate + " my report findings."],
    ]) {
      const body = JSON.stringify({ ...valid, [field]: value });
      assert.match(body, /\\ud(?:800|fff)/);
      const response = await POST(request(body));
      assert.equal(response.status, 400, field);
      assert.equal(response.headers.get("Cache-Control"), "no-store");
      assert.equal(response.headers.get("X-Content-Type-Options"), "nosniff");
      assert.equal(created.length, before);
    }
  }
});

test("support preserves valid supplementary characters and multiline Arabic text", async () => {
  const before = created.length;
  const input = {
    name: "عميل \u{10400}",
    email: "arabic-unicode@example.org",
    question: "أحتاج توضيح التقرير \u{1f4ca}\nPlease clarify these results.",
  };
  const response = await POST(request(JSON.stringify(input)));
  assert.equal(response.status, 201);
  assert.equal(created.length, before + 1);
  assert.equal(created.at(-1).requesterName, input.name);
  assert.equal(created.at(-1).question, input.question);
});


test("support drops oversized serialized source paths without losing the ticket", async () => {
  const before = created.length;
  const input = {
    name: "عميل عربي", email: "source@example.org",
    question: "أرجو توضيح نتائج التقرير",
  };
  const atLimit = "/" + "a".repeat(499);
  const shortArabic = "/ar/" + "ع".repeat(20);
  const longArabic = "/" + "ع".repeat(84);
  assert.ok(longArabic.length < 500);
  assert.ok(new URL(longArabic, "https://recomvia.test").pathname.length > 500);
  for (const [pageUrl, expected] of [
    [atLimit, atLimit],
    [shortArabic, new URL(shortArabic, "https://recomvia.test").pathname],
    [longArabic, ""],
    ["https://recomvia.test" + longArabic, ""],
  ]) {
    const response = await POST(request(JSON.stringify({ ...input, pageUrl })));
    assert.equal(response.status, 201, pageUrl);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(created.at(-1).pageUrl, expected);
    assert.equal(created.at(-1).question, input.question);
  }
  assert.equal(created.length, before + 4);
});

test("support drops unsafe raw source characters before URL normalization", async () => {
  const before = created.length;
  const input = {
    name: "عميل عربي", email: "source@example.org",
    question: "أرجو توضيح نتائج التقرير",
  };
  for (const pageUrl of [
    "\t/ar/contact", "/ar/contact\n", "/ar/\u202econtact",
    "/ar/\ufeffcontact", "/ar/\ud800contact",
  ]) {
    const response = await POST(request(JSON.stringify({ ...input, pageUrl })));
    assert.equal(response.status, 201, JSON.stringify(pageUrl));
    assert.equal(created.at(-1).pageUrl, "");
    assert.equal(created.at(-1).question, input.question);
  }
  const response = await POST(request(JSON.stringify({ ...input, pageUrl: "  /ar/contact?token=private#secret  " })));
  assert.equal(response.status, 201);
  assert.equal(created.at(-1).pageUrl, "/ar/contact");
  assert.equal(created.length, before + 6);
});
