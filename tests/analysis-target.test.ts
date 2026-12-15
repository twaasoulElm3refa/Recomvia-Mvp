import assert from "node:assert/strict";
import { runLiveReadinessScan } from "../lib/live-readiness";
import test from "node:test";
import {
  contextForTarget,
  generateTargetPrompts,
  parseTargetDiscovery,
  parseTargetInput,
  safeSourceUrl,
  targetCacheKey,
  type AnalysisTarget,
  type TargetInput,
} from "../lib/analysis-target";
import {
  aggregateActualVisibility,
  analyzeVisibilityResponse,
  runActualVisibility,
  type VisibilityEngineRun,
} from "../lib/ai-visibility";
import type {
  EngineAdapter,
  EngineResponse,
} from "../lib/ai-engines/engine-adapter";

const input: TargetInput = {
  input: "عمر مثال",
  kind: "person",
  context: "",
  language: "ar",
  websiteUrl: null,
};
const target: AnalysisTarget = {
  kind: "person",
  input: input.input,
  name: input.input,
  category: "صناعة المحتوى",
  country: "Global",
  language: "ar",
  aliases: ["Omar Example"],
  websiteUrl: null,
  identityConfirmed: true,
};
function response(
  text: string,
  urls: string[] = ["https://profiles.example/omar"],
): EngineResponse {
  return {
    provider: "Test",
    model: "test",
    responseText: text,
    surfaceType: "api_with_search",
    sources: [],
    citations: urls.map((url) => ({
      url,
      title: null,
      startIndex: null,
      endIndex: null,
    })),
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cachedInputTokens: 0,
      totalTokens: 2,
    },
    estimatedCostMicros: 100,
    durationMs: 1,
    retryCount: 0,
    providerRunId: "run-test",
    timestamp: new Date().toISOString(),
    error: null,
  };
}
function candidate(name = "عمر مثال") {
  return {
    kind: "person",
    name,
    description: "كاتب",
    category: "صناعة المحتوى",
    country: "Global",
    aliases: [],
    websiteUrl: null,
    sources: ["https://profiles.example/omar"],
  };
}

test("classifies URL inputs without forcing personal names or topics into domains", () => {
  assert.equal(
    parseTargetInput({ input: "example.com/CaseSensitive" }).websiteUrl,
    "https://example.com/CaseSensitive",
  );
  assert.equal(parseTargetInput({ url: "example.com" }).kind, "website");
  assert.equal(parseTargetInput({ input: "Dr. Ada Example" }).websiteUrl, null);
  assert.equal(parseTargetInput({ input: "صناعة المحتوى" }).kind, "auto");
  assert.equal(
    parseTargetInput({ input: "Apple", kind: "topic" }).kind,
    "topic",
  );
  assert.throws(() => parseTargetInput({ input: "https://127.0.0.1" }));
  assert.throws(() => parseTargetInput({ input: "x" }));
  assert.throws(() => parseTargetInput({ input: "Valid", kind: "unknown" }));
});

test("scan selectors reject hidden controls while preserving ordinary multilingual names", () => {
  for (const control of ["\u0000", "\u0009", "\u007f", "\u009f", "\u061c", "\u200e", "\u200f", "\u2029", "\u202e", "\u2067", "\u2069", "\ufeff"]) {
    assert.throws(() => parseTargetInput({ input: "Ada" + control + " Example" }), /invalid_input/);
    assert.throws(() => parseTargetInput({ input: "Ada Example", context: "Research" + control }), /invalid_context/);
  }
  for (const name of ["عُمَر مثال", "مؤسسة عربية", "Ada Example", "می\u200cروم"]) {
    const parsed = parseTargetInput({ input: name, context: "اللغة العربية", language: "ar" });
    assert.equal(parsed.input, name.normalize("NFC"));
    assert.equal(parsed.context, "اللغة العربية");
  }
});

test("scan selectors reject embedded or boundary BOM before trimming", () => {
  for (const invalid of ["\ufeffAda Example", "Ada\ufeffExample", "Ada Example\ufeff"]) {
    assert.throws(() => parseTargetInput({ input: invalid }), /invalid_input/);
    assert.throws(() => parseTargetInput({ input: "Ada Example", context: invalid }), /invalid_context/);
  }
  for (const url of ["\ufeffhttps://example.com", "https://example.com/\ufeff"]) {
    assert.throws(() => parseTargetInput({ url }), /invalid_input/);
  }
});

test("scan selectors reject unpaired surrogates but preserve supplementary characters", () => {
  for (const invalid of ["\ud800", "\udfff", "\ud800A", "\udfff\ud800"]) {
    assert.throws(() => parseTargetInput({ input: "Entity " + invalid }), /invalid_input/);
    assert.throws(() => parseTargetInput({ input: "Entity", context: invalid }), /invalid_context/);
    assert.throws(() => parseTargetInput({ url: "https://example.com/" + invalid }), /invalid_input/);
  }
  const name = "علامة 𐐷 🚀";
  const context = "Research 🧪";
  const parsed = parseTargetInput({ input: name, context, kind: "brand" });
  assert.equal(parsed.input, name);
  assert.equal(parsed.context, context);
});

test("target kind must be an actual allowed string, not a coercible JSON value", () => {
  for (const kind of [["auto"], ["website"], ["person"], ["brand"], ["topic"], [["topic"]], [], {}, true, 1]) {
    assert.throws(() => parseTargetInput({ input: "Valid example", kind }), /invalid_kind/);
  }
  for (const kind of ["auto", "person", "brand", "topic"]) {
    assert.equal(parseTargetInput({ input: "Valid example", kind }).kind, kind);
  }
  assert.equal(parseTargetInput({ input: "example.com", kind: "website" }).kind, "website");
  assert.equal(parseTargetInput({ input: "Valid example" }).kind, "auto");
  assert.equal(parseTargetInput({ input: "Valid example", kind: null }).kind, "auto");
});

test("new analysis accepts supported locales and defaults only when the locale is omitted", async () => {
  const en = parseTargetInput({ input: "Example topic", kind: "topic", language: "en" });
  const ar = parseTargetInput({ input: "Example topic", kind: "topic", language: "ar" });
  assert.equal(en.language, "en");
  assert.equal(ar.language, "ar");
  assert.deepEqual(parseTargetInput({ input: "Example topic", kind: "topic" }), en);
  assert.equal(parseTargetInput({ url: "example.com" }).language, "en");
  assert.notEqual(await targetCacheKey(en, "model-a", true), await targetCacheKey(ar, "model-a", true));
  for (const language of [null, "", "fr", "AR", "ar-SA", " en", ["ar"], { locale: "ar" }, true, 1]) {
    assert.throws(() => parseTargetInput({ input: "Example topic", language }), /invalid_language/);
  }
});

test("safe source URLs reject credentials and private hosts without rejecting fc-prefixed public names", () => {
  assert.equal(
    safeSourceUrl("https://fc-example.com"),
    "https://fc-example.com/",
  );
  for (const url of [
    "javascript:alert(1)",
    "https://localhost/",
    "https://10.0.0.1/",
    "https://user:secret@example.com/",
    "https://[::1]/",
  ])
    assert.equal(safeSourceUrl(url), null);
});

test("crawl input rejects IANA special-use IPv4 addresses before any network access", async () => {
  const rejected = [
    "https://192.0.0.8/",        // IETF protocol assignments
    "https://192.0.2.1/",        // TEST-NET-1
    "https://192.88.99.2/",      // deprecated anycast
    "https://198.18.0.1/",       // benchmarking
    "http://198.19.255.254/",   // second benchmarking /16
    "https://198.51.100.42/",   // TEST-NET-2
    "https://203.0.113.5/",     // TEST-NET-3
    "https://0xc0000201/",      // non-decimal spelling of 192.0.2.1
  ];
  const originalFetch = globalThis.fetch;
  let networkRequests = 0;
  globalThis.fetch = async () => {
    networkRequests++;
    throw new Error("A rejected URL must never reach fetch");
  };
  try {
    for (const address of rejected) {
      assert.equal(safeSourceUrl(address), null, address);
      assert.throws(() => parseTargetInput({ input: address }), /not a public website/, address);
      await assert.rejects(runLiveReadinessScan(address), /not a public website/, address);
    }
    assert.equal(networkRequests, 0, "all rejected addresses must fail before any request");
    // Do not accidentally block ordinary public IPv4 hosts or DNS names.
    assert.equal(safeSourceUrl("https://93.184.216.34/"), "https://93.184.216.34/");
    assert.equal(safeSourceUrl("https://public.example/"), "https://public.example/");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness rejects HTTP error and partial homepages before auxiliary crawling", async () => {
  const homepage = '<!doctype html><html lang="en"><head><title>Example</title></head><body><h1>Example</h1></body></html>';
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  try {
    for (const status of [206, 403, 404, 410, 429, 500, 503]) {
      requests.length = 0;
      globalThis.fetch = async (input) => {
        requests.push(String(input));
        return new Response(homepage, {
          status,
          headers: { "Content-Type": "text/html" },
        });
      };
      await assert.rejects(
        runLiveReadinessScan("https://status.example/"),
        new RegExp(`HTTP ${status}`),
        `a ${status} HTML response must never produce a readiness score`,
      );
      assert.deepEqual(requests, ["https://status.example/"], `status ${status} must not trigger auxiliary requests`);
    }

    requests.length = 0;
    globalThis.fetch = async (input) => {
      const url = String(input);
      requests.push(url);
      if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /", { headers: { "Content-Type": "text/plain" } });
      if (url.endsWith("/sitemap.xml")) return new Response("<urlset></urlset>", { headers: { "Content-Type": "application/xml" } });
      return new Response(homepage, { status: 200, headers: { "Content-Type": "text/html" } });
    };
    const result = await runLiveReadinessScan("https://status.example/");
    assert.equal(result.httpStatus, 200);
    assert.equal(requests.length, 3, "a valid homepage still performs the normal bounded crawl");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness rejects non-200 success statuses before auxiliary requests", async () => {
  const homepage = '<!doctype html><html lang="en"><head><title>Valid-looking placeholder</title></head><body><h1>Placeholder</h1></body></html>';
  const originalFetch = globalThis.fetch;
  const requests: string[] = [];
  try {
    for (const status of [201, 202, 203, 204, 205, 207, 208, 226]) {
      requests.length = 0;
      globalThis.fetch = async (url) => {
        requests.push(String(url));
        // The Fetch API forbids response bodies for 204 and 205.
        return new Response(status === 204 || status === 205 ? null : homepage, {
          status,
          headers: { "Content-Type": "text/html" },
        });
      };
      await assert.rejects(
        runLiveReadinessScan("https://pending.example/"),
        new RegExp(`HTTP ${status}; a complete HTTP 200 page is required`),
        `status ${status} must not produce a readiness score`,
      );
      assert.deepEqual(
        requests,
        ["https://pending.example/"],
        `status ${status} must not crawl robots.txt or sitemap.xml`,
      );
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("resolution requires citations returned by the API, not invented links in model JSON", () => {
  const good = parseTargetDiscovery(
    response(JSON.stringify({ status: "resolved", candidates: [candidate()] })),
    input,
  );
  assert.equal(good.status, "resolved");
  assert.equal(good.candidates[0].name, target.name);
  assert.equal(
    parseTargetDiscovery(
      response(
        JSON.stringify({ status: "resolved", candidates: [candidate()] }),
        [],
      ),
      input,
    ).status,
    "unresolved",
  );
  const noSearch = {
    ...response(
      JSON.stringify({ status: "resolved", candidates: [candidate()] }),
    ),
    surfaceType: "api_without_search" as const,
  };
  assert.equal(parseTargetDiscovery(noSearch, input).status, "unresolved");
  assert.equal(
    parseTargetDiscovery(response("not valid JSON"), input).status,
    "unresolved",
  );
});

test("identity evidence requires explicit HTTP(S) URLs on both sides of the citation match", () => {
  const url = "https://profiles.example/omar";
  const bare = "profiles.example/omar";
  const resolve = (sources: string[], citations: string[], websiteUrl: string | null = null) =>
    parseTargetDiscovery(response(JSON.stringify({
      status: "resolved", candidates: [{ ...candidate(), sources, websiteUrl }],
    }), citations), input);

  for (const invalid of [bare, "//profiles.example/omar", "javascript:alert(1)"]) {
    assert.equal(resolve([url], [invalid]).status, "unresolved");
    assert.equal(resolve([invalid], [url]).status, "unresolved");
    assert.equal(resolve([invalid], [invalid]).status, "unresolved");
  }
  const valid = resolve([url], [url], url);
  assert.equal(valid.status, "resolved");
  assert.deepEqual(valid.candidates[0].sources, [url]);
  assert.equal(valid.candidates[0].websiteUrl, url);
  const inventedWebsite = resolve([url], [url], bare);
  assert.equal(inventedWebsite.status, "resolved");
  assert.equal(inventedWebsite.candidates[0].websiteUrl, null);
  const http = "http://profiles.example/omar";
  assert.equal(resolve([http], [http]).status, "resolved");
  assert.equal(resolve([http], [url]).status, "unresolved");
  // Normal URL canonicalization remains available for explicitly cited links.
  const normalized = resolve(["https://PROFILES.example/omar"], [url], url);
  assert.deepEqual(normalized.candidates[0].sources, [url]);
  assert.equal(parseTargetInput({ input: bare }).websiteUrl, url);
});

test("identity descriptions are checked before truncation and preserve ordinary multilingual text", () => {
  for (const description of ["A".repeat(451) + "\u202e", "A".repeat(451) + "&#8238;"]) {
    const provider = response(JSON.stringify({ status: "resolved", candidates: [{ ...candidate(), description }] }));
    const result = parseTargetDiscovery(provider, input);
    assert.equal(result.status, "unresolved");
    assert.deepEqual(result.candidates, []);
    assert.equal(result.response, provider);
  }
  for (const description of ["باحث في الإعلام والاتصال", "Research &amp; development"]) {
    const provider = response(JSON.stringify({ status: "resolved", candidates: [{ ...candidate(), description }] }));
    const result = parseTargetDiscovery(provider, input);
    assert.equal(result.status, "resolved");
    assert.equal(result.candidates[0].description, description.replace("&amp;", "&"));
  }
});

test("provider identity selectors reject raw and escaped controls before measurement", () => {
  for (const control of ["\u202e", "\u2067", "\u009f", "\u0009", "&#8238;", "&#x2067;", "\ufeff", "&#65279;", "&#xFEFF;", "\ud800", "\udfff"]) {
    for (const field of ["name", "description", "category", "country", "aliases"]) {
      const value = "Ada" + control + " Example";
      const malformed = { ...candidate(), [field]: field === "aliases" ? ["Valid alias", value] : value };
      const provider = response(JSON.stringify({ status: "resolved", candidates: [malformed] }));
      const result = parseTargetDiscovery(provider, input);
      assert.equal(result.status, "unresolved", JSON.stringify({ control, field }));
      assert.deepEqual(result.candidates, []);
      assert.equal(result.response, provider, "retain provider accounting");
    }
  }
  const valid = { ...candidate("عُمَر مثال"), aliases: ["می\u200cروم", "Omar&nbsp;Example"], country: "المملكة العربية السعودية" };
  const clean = parseTargetDiscovery(
    response(JSON.stringify({ status: "resolved", candidates: [valid] })), input,
  );
  assert.equal(clean.status, "resolved");
  assert.equal(clean.candidates[0].name, valid.name);
  assert.deepEqual(clean.candidates[0].aliases, valid.aliases);
  const mixed = parseTargetDiscovery(
    response(JSON.stringify({ status: "resolved", candidates: [{ ...candidate(), name: "Ada&#8238; Example" }, valid] })), input,
  );
  assert.equal(mixed.status, "ambiguous");
  assert.equal(mixed.candidates.length, 1);
  assert.equal(mixed.candidates[0].name, valid.name);
});

test("provider identity text never truncates inside a valid supplementary character", () => {
  const original = {
    ...candidate(),
    name: "N".repeat(159) + "🚀",
    description: "D".repeat(449) + "🚀",
    category: "C".repeat(99) + "🚀",
    country: "G".repeat(79) + "🚀",
    aliases: ["A".repeat(159) + "🚀", "Valid 🚀 alias"],
  };
  const result = parseTargetDiscovery(
    response(JSON.stringify({ status: "resolved", candidates: [original] })), input,
  );
  assert.equal(result.status, "resolved");
  const selected = result.candidates[0];
  assert.equal(selected.name, "N".repeat(159));
  assert.equal(selected.description, "D".repeat(449));
  assert.equal(selected.category, "C".repeat(99));
  assert.equal(selected.country, "G".repeat(79));
  assert.deepEqual(selected.aliases, ["A".repeat(159), "Valid 🚀 alias"]);
  const complete = parseTargetDiscovery(
    response(JSON.stringify({ status: "resolved", candidates: [{ ...candidate("N".repeat(158) + "🚀") }] })), input,
  );
  assert.equal(complete.candidates[0].name, "N".repeat(158) + "🚀");
});

test("entity discovery rejects leftover candidates when provider status is unresolved or invalid", () => {
  for (const kind of ["auto", "person", "brand"] as const) {
    const request = { ...input, kind };
    const citedCandidate = { ...candidate(), kind: kind === "brand" ? "brand" : "person" };
    for (const status of ["unresolved", "unknown", "", null, undefined, ["resolved"], true, 1]) {
      const result = parseTargetDiscovery(
        response(JSON.stringify({ status, candidates: [citedCandidate] })),
        request,
      );
      assert.equal(result.status, "unresolved", JSON.stringify({ kind, status }));
      assert.deepEqual(result.candidates, []);
      assert.ok(result.response, "retain provider response for accounting");
    }
    for (const status of ["resolved", "ambiguous"] as const) {
      const result = parseTargetDiscovery(
        response(JSON.stringify({ status, candidates: [citedCandidate] })),
        request,
      );
      assert.equal(result.status, status);
      assert.equal(result.candidates.length, 1);
    }
    const topic = parseTargetDiscovery(
      response(JSON.stringify({ status: "topic", candidates: [citedCandidate] })),
      request,
    );
    assert.equal(topic.status, kind === "auto" ? "topic" : "unresolved");
    assert.deepEqual(topic.candidates, []);
  }
});

test("namesakes require confirmation, including explicit ambiguity after one source is rejected", () => {
  const two = parseTargetDiscovery(
    response(
      JSON.stringify({
        status: "resolved",
        candidates: [candidate(), candidate("عمر مثال الثاني")],
      }),
    ),
    input,
  );
  assert.equal(two.status, "ambiguous");
  assert.notEqual(two.candidates[0].id, two.candidates[1].id);
  const one = parseTargetDiscovery(
    response(
      JSON.stringify({ status: "ambiguous", candidates: [candidate()] }),
    ),
    input,
  );
  assert.equal(one.status, "ambiguous");
});

test("identity discovery never automatically selects the last evidenced candidate from a contradictory resolved list", () => {
  const valid = candidate();
  const unsupported = {
    ...candidate("عمر مثال آخر"),
    sources: ["https://uncited.example/other"],
  };
  for (const rawCandidates of [
    [valid, unsupported],
    [unsupported, valid],
    [valid, null],
    [valid, { ...unsupported, kind: "brand" }],
    [valid, unsupported, unsupported, unsupported, unsupported],
  ]) {
    const result = parseTargetDiscovery(
      response(JSON.stringify({ status: "resolved", candidates: rawCandidates })),
      input,
    );
    assert.equal(result.status, "ambiguous");
    assert.equal(result.candidates.length, 1);
    assert.equal(result.candidates[0].name, valid.name);
    assert.ok(result.response, "preserve provider accounting");
  }
  const single = parseTargetDiscovery(
    response(JSON.stringify({ status: "resolved", candidates: [valid] })),
    input,
  );
  assert.equal(single.status, "resolved");
  const none = parseTargetDiscovery(
    response(JSON.stringify({ status: "resolved", candidates: [unsupported, null] })),
    input,
  );
  assert.equal(none.status, "unresolved");
  assert.deepEqual(none.candidates, []);
});

test("explicit people and brands cannot be silently reinterpreted as topics", () => {
  const result = response(JSON.stringify({ status: "topic", candidates: [] }));
  assert.equal(parseTargetDiscovery(result, input).status, "unresolved");
  assert.equal(
    parseTargetDiscovery(result, { ...input, kind: "auto" }).status,
    "topic",
  );
});

test("named identity questions are separated from unbranded questions and aliases do not leak", () => {
  const prompts = generateTargetPrompts(target);
  assert.equal(prompts.length, 3);
  assert.equal(prompts[0].intent, "identity");
  assert.ok(prompts[0].question.includes(target.name));
  for (const prompt of prompts.slice(1)) {
    assert.ok(!prompt.question.includes(target.name));
    assert.ok(!prompt.question.includes("Omar Example"));
    assert.ok(prompt.question.includes("صناعة المحتوى"));
  }
  for (const category of [
    `${target.category} ${target.name} Omar Example`,
    "",
  ]) {
    const protectedPrompts = generateTargetPrompts({ ...target, category });
    assert.equal(protectedPrompts.length, category ? 3 : 1);
    assert.equal(
      protectedPrompts.filter((prompt) => prompt.intent !== "identity").length,
      category ? 2 : 0,
    );
    for (const prompt of protectedPrompts.slice(1)) {
      assert.ok(!prompt.question.includes(target.name));
      assert.ok(!prompt.question.includes("Omar Example"));
    }
  }
});

test("unbranded entity questions reject residual HTML-escaped aliases in the specialty", () => {
  for (const [alias, category] of [
    ["Omar&nbsp;Example", "Content strategy Omar-Example"],
    ["Omar&#32;Example", "Content strategy OMAR.EXAMPLE"],
    ["Omar&#x20;Example", "Content strategy Omar&#45;Example"],
  ]) {
    for (const limit of [3, 6, 12]) {
      const prompts = generateTargetPrompts({ ...target, aliases: [alias], category }, limit);
      assert.deepEqual(prompts.map((prompt) => prompt.intent), ["identity"], category);
    }
  }
  const escapedAlias = { ...target, aliases: ["Omar&nbsp;Example"] };
  assert.equal(generateTargetPrompts({ ...escapedAlias, category: "Content strategy" }, 12).length, 12);
  const cleaned = generateTargetPrompts({ ...escapedAlias, category: "Content strategy Omar Example" }, 12);
  assert.equal(cleaned.length, 12);
  assert.ok(cleaned.slice(1).every((prompt) => !prompt.question.includes("Omar Example")));
});

test("invisible format characters cannot conceal a name in unbranded questions", () => {
  for (const format of ["\u200b", "\u200c", "\u200d", "\u2060", "\ufeff", "&#8203;"]) {
    const disguised = "Om" + format + "ar Example";
    for (const limit of [3, 6, 12]) {
      for (const patch of [
        { category: "Content strategy " + disguised },
        { country: disguised + " Region" },
        { aliases: [disguised], category: "Content strategy Omar-Example" },
      ]) {
        const prompts = generateTargetPrompts({ ...target, ...patch }, limit);
        assert.deepEqual(prompts.map((prompt) => prompt.intent), ["identity"], JSON.stringify(patch));
      }
    }
  }
  const category = "توسعه نرم\u200cافزار";
  const prompts = generateTargetPrompts({ ...target, category }, 12);
  assert.equal(prompts.length, 12);
  assert.ok(prompts.slice(1).every((prompt) => prompt.question.includes(category)));
});

test("unbranded questions cannot leak target names through the inferred market", () => {
  for (const country of [
    target.name,
    "منطقة عمر مثال",
    "OMAR-EXAMPLE",
    "Omar&nbsp;Example",
    "Omar&#32;Example",
  ]) {
    for (const limit of [3, 6, 12]) {
      const prompts = generateTargetPrompts({ ...target, country }, limit);
      assert.deepEqual(prompts.map((prompt) => prompt.intent), ["identity"], country);
      assert.equal(prompts[0].country, country, "do not change the declared market");
    }
  }
  const brand: AnalysisTarget = {
    ...target,
    kind: "brand",
    name: "Acme Studio",
    input: "Acme Studio",
    aliases: ["Acme"],
    category: "Film production",
    language: "en",
    country: "Acme Region",
  };
  assert.deepEqual(generateTargetPrompts(brand, 12).map((prompt) => prompt.intent), ["identity"]);
  for (const country of ["Global", "Saudi Arabia", "المملكة العربية السعودية"]) {
    const prompts = generateTargetPrompts({ ...target, country }, 12);
    assert.equal(prompts.length, 12, country);
    assert.ok(prompts.slice(1).every((prompt) => prompt.question.includes(country)));
  }
  assert.equal(generateTargetPrompts({ ...brand, country: "United Kingdom" }, 12).length, 12);
});

test("missing website does not break alias detection and negative recommendations are not promoted", () => {
  const result = analyzeVisibilityResponse({
    brand: target.name,
    aliases: target.aliases,
    sourceUrl: "",
    knownCompetitors: [],
    citations: [],
    responseText: "Omar Example is not recommended for this task.",
  });
  assert.equal(result.brandVisible, true);
  assert.notEqual(result.recommendationStatus, "recommended");
});

test("identity mentions and runs without evidenced search never inflate the visibility percentage", () => {
  const run = (
    intent: VisibilityEngineRun["intent"],
    mentioned: boolean,
    surfaceType: VisibilityEngineRun["surfaceType"] = "api_with_search",
  ) =>
    ({
      intent,
      responseText: "Sample",
      error: null,
      surfaceType,
      analysis: { brandVisible: mentioned },
    }) as VisibilityEngineRun;
  const result = aggregateActualVisibility(
    [
      run("identity", true),
      run("recommendation", false),
      run("discovery", true, "api_without_search"),
    ],
    3,
  );
  assert.equal(result.score, 0);
  assert.equal(result.status, "partial");
  assert.equal(
    aggregateActualVisibility([run("identity", true)], 1).score,
    null,
  );
});

test("topic analysis preserves names and sources while having no brand or readiness score", async () => {
  const topic = { ...target, kind: "topic" as const, name: "Content strategy" };
  const adapter: EngineAdapter = {
    provider: "Test",
    model: "test",
    run: async () =>
      response(
        "1. Sample Institute — research on content.\n2. Example Author — a practitioner.",
      ),
  };
  const result = await runActualVisibility({
    adapter,
    context: contextForTarget(topic),
    prompts: generateTargetPrompts(topic),
    useDomainAlias: false,
  });
  assert.equal(result.score, null);
  assert.equal(result.status, "measured");
  assert.equal(result.engineRuns.length, 2);
  assert.ok(
    result.engineRuns[0].analysis.competitorsMentioned.includes(
      "Sample Institute",
    ),
  );
  assert.equal(
    result.engineRuns[0].analysis.recommendationStatus,
    "unavailable",
  );
});

test("website inputs preserve distinct Unicode path and query octets and cache identities", async () => {
  const decomposed = "https://unicode.example/cafe\u0301?q=ا\u0654";
  const composed = decomposed.normalize("NFC");
  const expected = "https://unicode.example/cafe%CC%81?q=%D8%A7%D9%94";
  const expectedComposed = "https://unicode.example/caf%C3%A9?q=%D8%A3";
  assert.notEqual(expected, expectedComposed);
  for (const payload of [
    { input: decomposed },
    { input: decomposed, kind: "website" },
    { url: decomposed },
    { input: decomposed.replace("https://", "") },
    { input: " " + decomposed + " " },
  ]) {
    const parsed = parseTargetInput(payload);
    assert.equal(parsed.websiteUrl, expected);
    assert.equal(parsed.input, expected);
    assert.equal(parsed.kind, "website");
    assert.notEqual(
      await targetCacheKey(parsed, "model-a", true),
      await targetCacheKey(parseTargetInput({ input: composed }), "model-a", true),
    );
  }
  assert.equal(parseTargetInput({ input: composed }).websiteUrl, expectedComposed);
  assert.equal(
    await targetCacheKey(parseTargetInput({ input: expected }), "model-a", true),
    await targetCacheKey(parseTargetInput({ input: decomposed }), "model-a", true),
  );
  assert.equal(parseTargetInput({ input: "  Cafe\u0301   Example  ", kind: "brand" }).input, "Café Example");
});

test("cache separates kinds, clarification, language, model and URL path case", async () => {
  const base = await targetCacheKey(input, "model-a", true);
  const variants = [
    { ...input, kind: "topic" as const },
    { ...input, context: "different person" },
    { ...input, language: "en" as const },
  ];
  for (const variant of variants)
    assert.notEqual(await targetCacheKey(variant, "model-a", true), base);
  assert.notEqual(await targetCacheKey(input, "model-b", true), base);
  assert.notEqual(
    await targetCacheKey(
      parseTargetInput({ input: "example.com/Path" }),
      "a",
      true,
    ),
    await targetCacheKey(
      parseTargetInput({ input: "example.com/path" }),
      "a",
      true,
    ),
  );
});

test("unknown personal-brand specialty cannot generate generic unbranded visibility measurements", () => {
  const prompts = generateTargetPrompts({ kind: "person", input: "Ada Example", name: "Ada Example", aliases: [], category: "", language: "en", country: "Global", websiteUrl: null, identityConfirmed: true }, 12);
  assert.deepEqual(prompts.map((prompt) => prompt.intent), ["identity"]);
});


test("oversized unannounced crawler response is cancelled before the whole body is buffered", async () => {
  const originalFetch = globalThis.fetch;
  let chunksProduced = 0;
  let cancelled = false;
  const usage = { requestCount: 0, bytesFetched: 0 };
  globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      chunksProduced++;
      controller.enqueue(new Uint8Array(256_000));
      if (chunksProduced === 20) controller.close();
    },
    cancel() { cancelled = true; },
  }), { headers: { "Content-Type": "text/html" } });
  try {
    await assert.rejects(
      runLiveReadinessScan("https://large.example/", undefined, usage),
      /larger than the scan safety limit/,
    );
    assert.equal(cancelled, true, "stream must be cancelled when the cap is reached");
    assert.deepEqual(usage, { requestCount: 1, bytesFetched: 6 * 256_000 });
    assert.ok(chunksProduced < 20, "the crawler must not download the entire response");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("failed auxiliary streams still account for delivered bytes without extra requests", async () => {
  const originalFetch = globalThis.fetch;
  const html = '<!doctype html><html lang="en"><head><title>Usage fixture</title></head><body><h1>Home</h1></body></html>';
  const encoder = new TextEncoder();
  const usage = { requestCount: 0, bytesFetched: 0 };
  let robotsCancelled = false;
  let sitemapReads = 0;
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/") return new Response(html, { headers: { "Content-Type": "text/html" } });
    if (path === "/robots.txt") return new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(200_000)); },
      cancel() { robotsCancelled = true; },
    }));
    if (path === "/sitemap.xml") return new Response(new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sitemapReads++ === 0) controller.enqueue(new Uint8Array(123));
        else controller.error(new Error("fixture stream interrupted"));
      },
    }));
    throw new Error("Unexpected fixture path: " + path);
  };
  try {
    const result = await runLiveReadinessScan("https://usage-fixture.example/", undefined, usage);
    assert.equal(robotsCancelled, true);
    assert.equal(result.findings.find((item) => item.code === "robots_policy")?.status, "fail");
    assert.equal(result.findings.find((item) => item.code === "xml_sitemap")?.status, "fail");
    assert.deepEqual(usage, { requestCount: 3, bytesFetched: encoder.encode(html).byteLength + 400_000 + 123 });
    assert.equal(result.bytesFetched, usage.bytesFetched);
    assert.equal(result.requestCount, usage.requestCount);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bounded crawler preserves UTF-8 across response stream chunks and counts bytes", async () => {
  const originalFetch = globalThis.fetch;
  const html = '<!doctype html><html lang="ar"><head><title>اختبار تقني</title></head><body><h1>مرحبًا بالعالم</h1></body></html>';
  const robots = "User-agent: *\nAllow: /";
  const sitemap = "<urlset></urlset>";
  const encoded = new TextEncoder().encode(html);
  const firstArabicByte = encoded.findIndex((byte) => byte > 127);
  assert.ok(firstArabicByte >= 0);
  const usage = { bytesFetched: 0, requestCount: 0 };
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) return new Response(robots, { headers: { "Content-Type": "text/plain" } });
    if (url.endsWith("/sitemap.xml")) return new Response(sitemap, { headers: { "Content-Type": "application/xml" } });
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoded.slice(0, firstArabicByte + 1));
        controller.enqueue(encoded.slice(firstArabicByte + 1));
        controller.close();
      },
    }), { headers: { "Content-Type": "text/html" } });
  };
  try {
    const result = await runLiveReadinessScan("https://arabic.example/", undefined, usage);
    assert.match(result.pageText, /مرحبًا بالعالم/);
    assert.equal(usage.requestCount, 3);
    assert.equal(usage.bytesFetched,
      encoded.byteLength + new TextEncoder().encode(robots).byteLength + new TextEncoder().encode(sitemap).byteLength);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("redirect crawl cancels unused response streams before following a safe location", async () => {
  const originalFetch = globalThis.fetch;
  const urls: string[] = [];
  let redirectCancelled = false;
  let redirectChunks = 0;
  const usage = { requestCount: 0, bytesFetched: 0 };
  globalThis.fetch = async (input) => {
    const url = String(input);
    urls.push(url);
    if (url === "https://redirected.example/") {
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          redirectChunks++;
          controller.enqueue(new Uint8Array(64_000));
        },
        cancel() { redirectCancelled = true; },
      }), { status: 302, headers: { Location: "/landing" } });
    }
    if (url.endsWith("/landing")) {
      return new Response('<!doctype html><html lang="en"><head><title>Redirect target</title></head><body><h1>Landing</h1></body></html>',
        { headers: { "Content-Type": "text/html" } });
    }
    if (url.endsWith("/robots.txt")) return new Response("User-agent: *\\nAllow: /");
    if (url.endsWith("/sitemap.xml")) return new Response("<urlset></urlset>");
    throw new Error("Unexpected crawler destination: " + url);
  };
  try {
    const result = await runLiveReadinessScan("https://redirected.example/", undefined, usage);
    assert.equal(result.finalUrl, "https://redirected.example/landing");
    assert.equal(redirectCancelled, true, "discard the redirect body instead of leaving it downloading");
    assert.ok(redirectChunks <= 2, "must not consume a large redirect body");
    assert.deepEqual(urls, [
      "https://redirected.example/",
      "https://redirected.example/landing",
      "https://redirected.example/robots.txt",
      "https://redirected.example/sitemap.xml",
    ]);
    assert.equal(usage.requestCount, 4);
    assert.ok(usage.bytesFetched < 64_000, "discarded redirect bytes are not page evidence");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("malformed redirect without Location also releases its unused body", async () => {
  const originalFetch = globalThis.fetch;
  let cancelled = false;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    return new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(32_000)); },
      cancel() { cancelled = true; },
    }), { status: 301 });
  };
  try {
    await assert.rejects(runLiveReadinessScan("https://redirected.example/"), /incomplete redirect/);
    assert.equal(cancelled, true, "failed redirects must not leave downloads running");
    assert.equal(calls, 1, "missing redirect targets must never be fetched");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("redirect loops stop before repeating an HTTP destination, ignoring fragments", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://redirect-loop.example";
  try {
    for (const entry of [
      { locations: ["/"], requested: ["/"] },
      { locations: ["#section"], requested: ["/"] },
      { locations: ["/next#one", "/#two"], requested: ["/", "/next"] },
      { locations: ["/?step=1", "/?step=2", "/?step=1#again"], requested: ["/", "/?step=1", "/?step=2"] },
    ]) {
      const requested: string[] = [];
      const usage = { requestCount: 0, bytesFetched: 0 };
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        assert.equal(url.hash, "");
        requested.push(url.pathname + url.search);
        assert.ok(requested.length <= entry.locations.length);
        return new Response(null, { status: 302, headers: { Location: entry.locations[requested.length - 1] } });
      };
      await assert.rejects(runLiveReadinessScan(origin + "/", undefined, usage), /redirect loop/);
      assert.deepEqual(requested, entry.requested);
      assert.equal(usage.requestCount, entry.requested.length);
      assert.equal(usage.bytesFetched, 0);
    }

    const requested: string[] = [];
    globalThis.fetch = async (input) => {
      const url = new URL(String(input));
      assert.equal(url.hash, "");
      requested.push(url.pathname + url.search);
      if (url.pathname === "/") return new Response(null, { status: 302, headers: { Location: "/landing?step=1#top" } });
      if (url.pathname === "/landing" && url.search === "?step=1") return new Response(null, { status: 302, headers: { Location: "?step=2#bottom" } });
      if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /");
      if (url.pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
      return new Response("<html><head><title>Landing page</title></head><body><h1>Landing</h1></body></html>", { headers: { "Content-Type": "text/html" } });
    };
    const result = await runLiveReadinessScan(origin + "/");
    assert.equal(result.finalUrl, origin + "/landing?step=2");
    assert.deepEqual(requested, ["/", "/landing?step=1", "/landing?step=2", "/robots.txt", "/sitemap.xml"]);
    assert.equal(result.requestCount, 5);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("malformed redirect locations are rejected before a second request", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://redirected.example/";
  try {
    for (const location of [
      "https:///other.example/path",
      "https://@other.example/path",
      "https://:@other.example/path",
      "//@other.example/path",
      "//:@other.example/path",
      "https:other.example/path",
      "https:/other.example/path",
      "///other.example/path",
      "//?next=other.example",
      "//",
      "/\\other.example/path",
      "/land\ting",
      "/raw space",
    ]) {
      const requests: string[] = [];
      let cancelled = false;
      globalThis.fetch = async (input) => {
        requests.push(String(input));
        if (requests.length > 1) throw new Error("Unexpected second fetch");
        return new Response(new ReadableStream<Uint8Array>({
          start(controller) { controller.enqueue(new Uint8Array(8)); },
          cancel() { cancelled = true; },
        }), { status: 302, headers: { Location: location } });
      };
      await assert.rejects(runLiveReadinessScan(origin), /malformed redirect/, location);
      assert.deepEqual(requests, [origin], location);
      assert.equal(cancelled, true, location);
    }
    for (const [location, expected] of [
      ["/landing%20page", "https://redirected.example/landing%20page"],
      ["//redirected.example/landing", "https://redirected.example/landing"],
      ["HTTPS://redirected.example/landing", "https://redirected.example/landing"],
      ["landing?x=1", "https://redirected.example/landing?x=1"],
      ["/@landing?x=@", "https://redirected.example/@landing?x=@"],
    ]) {
      const requests: string[] = [];
      globalThis.fetch = async (input) => {
        const url = String(input);
        requests.push(url);
        if (url === origin) return new Response(null, { status: 302, headers: { Location: location } });
        if (url.endsWith("/robots.txt")) return new Response("User-agent: *\nAllow: /");
        if (url.endsWith("/sitemap.xml")) return new Response("<urlset></urlset>");
        return new Response('<html lang="en"><head><title>Landing</title></head><body><h1>Landing</h1></body></html>', {
          headers: { "Content-Type": "text/html" },
        });
      };
      const result = await runLiveReadinessScan(origin);
      assert.equal(result.finalUrl, expected, location);
      assert.equal(requests[1], expected, location);
      assert.equal(requests.length, 4, location);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("declared oversized homepage responses cancel their body before a download starts", async () => {
  const originalFetch = globalThis.fetch;
  let cancelled = false;
  let produced = 0;
  const usage = { requestCount: 0, bytesFetched: 0 };
  globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      produced++;
      controller.enqueue(new Uint8Array(64_000));
    },
    cancel() { cancelled = true; },
  }), { headers: { "Content-Type": "text/html", "Content-Length": "1500001" } });
  try {
    await assert.rejects(
      runLiveReadinessScan("https://oversized.example/", undefined, usage),
      /larger than the scan safety limit/,
    );
    assert.equal(cancelled, true, "discarded response must release its stream");
    assert.ok(produced <= 2, "rejected payload must never be downloaded");
    assert.deepEqual(usage, { requestCount: 1, bytesFetched: 0 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("declared oversized robots responses are cancelled without losing homepage evidence", async () => {
  const originalFetch = globalThis.fetch;
  const html = '<!doctype html><html lang="ar"><head><title>صفحة عربية</title></head><body><h1>مرحبًا</h1></body></html>';
  const sitemap = "<urlset></urlset>";
  let cancelled = false;
  const usage = { requestCount: 0, bytesFetched: 0 };
  globalThis.fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/robots.txt")) {
      return new Response(new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new Uint8Array(8)); },
        cancel() { cancelled = true; },
      }), { headers: { "Content-Length": "350001" } });
    }
    if (url.endsWith("/sitemap.xml")) return new Response(sitemap);
    if (url === "https://oversized-robots.example/") return new Response(html, { headers: { "Content-Type": "text/html" } });
    throw new Error("Unexpected destination: " + url);
  };
  try {
    const result = await runLiveReadinessScan("https://oversized-robots.example/", undefined, usage);
    assert.equal(cancelled, true, "rejected robots payload must stop downloading");
    assert.equal(result.findings.find((item) => item.code === "robots_policy")?.status, "fail");
    assert.match(result.pageText, /مرحبًا/);
    assert.deepEqual(usage, {
      requestCount: 3,
      bytesFetched: new TextEncoder().encode(html + sitemap).byteLength,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("robots readiness scopes root Disallow to wildcard groups rather than unrelated bots", async () => {
  const originalFetch = globalThis.fetch;
  const html = '<!doctype html><html lang="en"><head><title>Fixture for robots policies</title></head><body><h1>Home</h1></body></html>';
  const cases: Array<[string, boolean]> = [
    ["User-agent: *\nAllow: /\n\nUser-agent: BadBot\nDisallow: /", true],
    ["User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nAllow: /", true],
    ["User-agent: *\nDisallow: /private\n\nUser-agent: BadBot\nDisallow: /", true],
    ["User-agent: *\nDisallow: / # site-wide block\n\nUser-agent: BadBot\nAllow: /", false],
    ["User-agent: ExampleBot\nUser-agent: *\nDisallow: /", false],
    ["User-agent: *\nDisallow: /\nAllow: /", true],
    ["User-agent: *\nAllow: /\nUser-agent: BadBot\nDisallow: / # only the named bot", true],
  ];
  try {
    for (const [robots, allowed] of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response(robots, { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://robots-fixture.example/");
      const finding = result.findings.find((item) => item.code === "robots_policy");
      assert.ok(finding);
      assert.equal(finding.status, allowed ? "pass" : "fail", robots);
      assert.equal(finding.awardedPoints, allowed ? 7 : 0, robots);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness awards schema scores only for parseable JSON-LD with declared types", async () => {
  const originalFetch = globalThis.fetch;
  const script = (data: string) => '<script type="application/ld+json">' + data + "</script>";
  const cases: Array<{
    name: string;
    markup: string;
    validBlocks: number;
    organization: boolean;
    faq: boolean;
  }> = [
    { name: "malformed object", markup: script('{"@type":"Organization",}'), validBlocks: 0, organization: false, faq: false },
    { name: "schema graph and type array", markup: script('{"@context":"https://schema.org","@graph":[{"@type":["Thing","Organization"]},{"@type":"FAQPage"}]}'), validBlocks: 1, organization: true, faq: true },
    { name: "only the valid block counts", markup: script('{"@type":"FAQPage",}') + script('[{"@type":"https://schema.org/Organization"},{"@type":"Product"}]'), validBlocks: 1, organization: true, faq: false },
    { name: "scalar is not structured data", markup: script('"Organization"'), validBlocks: 0, organization: false, faq: false },
    { name: "generic JSON lacks schema fields", markup: script('{"name":"No schema keywords"}'), validBlocks: 0, organization: false, faq: false },
    { name: "unrelated JSON script is not JSON-LD", markup: '<script type="application/json">{"@type":"Organization"}</script>', validBlocks: 0, organization: false, faq: false },
    { name: "type must match exactly", markup: script('{"@type":"OtherOrganization"}'), validBlocks: 1, organization: false, faq: false },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html lang="en"><head><title>Structured data fixture</title>' +
        entry.markup + '</head><body><h1>Welcome</h1></body></html>';
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://schema-fixture.example/");
      const findings = new Map(result.findings.map((finding) => [finding.code, finding]));
      assert.equal(findings.get("structured_data")?.status, entry.validBlocks ? "pass" : "fail", entry.name);
      assert.equal(findings.get("structured_data")?.awardedPoints, entry.validBlocks ? 8 : 0, entry.name);
      assert.match(findings.get("structured_data")?.evidence || "", new RegExp("^" + entry.validBlocks + " parseable"), entry.name);
      assert.equal(findings.get("organization_entity")?.status, entry.organization ? "pass" : "fail", entry.name);
      assert.equal(findings.get("answer_structure")?.status, entry.faq ? "pass" : "fail", entry.name);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("robots readiness rejects named search and scan crawler blocks without misreading unrelated bots", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://named-robots.example";
  const html = '<!doctype html><html lang="en"><head><title>Named robots fixture</title></head><body><h1>Home</h1></body></html>';
  const cases: Array<{ label: string; path: string; policy: string; blocked: boolean }> = [
    { label: "Googlebot blocked despite wildcard allow", path: "/", policy: "User-agent: *\nAllow: /\n\nUser-agent: Googlebot\nDisallow: /", blocked: true },
    { label: "Bingbot blocked despite wildcard allow", path: "/", policy: "User-agent: Bingbot\nDisallow: /\n\nUser-agent: *\nAllow: /", blocked: true },
    { label: "RecomviaBot blocked despite wildcard allow", path: "/", policy: "User-agent: *\nAllow: /\n\nUser-agent: RECOMVIABOT\nDisallow: /", blocked: true },
    { label: "named path block applies to scanned path", path: "/private/report", policy: "User-agent: Googlebot\nDisallow: /private\n\nUser-agent: *\nAllow: /", blocked: true },
    { label: "named path exception overrides a broader block", path: "/private/open", policy: "User-agent: Googlebot\nDisallow: /private\nAllow: /private/open\n\nUser-agent: *\nAllow: /", blocked: false },
    { label: "named bot allow does not override wildcard denial of others", path: "/", policy: "User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nAllow: /", blocked: true },
    { label: "unrelated bot denied while major crawlers are permitted", path: "/", policy: "User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nAllow: /", blocked: false },
    { label: "Googlebot-Image policy does not apply to Googlebot", path: "/", policy: "User-agent: Googlebot-Image\nDisallow: /\n\nUser-agent: *\nAllow: /", blocked: false },
    { label: "named agent with no rules does not inherit wildcard denial", path: "/", policy: "User-agent: Googlebot\nAllow: /\n\nUser-agent: Bingbot\nAllow: /\n\nUser-agent: RecomviaBot\nAllow: /\n\nUser-agent: *\nDisallow: /", blocked: false },
  ];
  try {
    for (const entry of cases) {
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const pathname = new URL(String(input)).pathname;
        requested.push(pathname);
        if (pathname === "/robots.txt") return new Response(entry.policy, { headers: { "Content-Type": "text/plain" } });
        if (pathname === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "Content-Type": "application/xml" } });
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      };
      const result = await runLiveReadinessScan(origin + entry.path);
      const finding = result.findings.find((row) => row.code === "robots_policy");
      assert.ok(finding, entry.label);
      assert.equal(finding.awardedPoints, entry.blocked ? 0 : 7, entry.label);
      assert.equal(finding.status, entry.blocked ? "fail" : "pass", entry.label);
      assert.deepEqual(requested, [entry.path, "/robots.txt", "/sitemap.xml"], entry.label);
      assert.equal(result.requestCount, 3, entry.label + ": no additional HTTP requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("auxiliary discovery never fetches cross-origin robots or sitemap URLs", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://auxiliary-fixture.example";
  const homepage = '<!doctype html><html lang="en"><head><title>Bounded auxiliary crawl</title></head><body><h1>Home</h1></body></html>';
  const cases: Array<{
    name: string;
    robots: string;
    sitemapPath: string;
    robotsRedirect?: boolean;
    sitemapRedirect?: boolean;
    robotsPass: boolean;
    sitemapPass: boolean;
  }> = [
    {
      name: "absolute off-origin sitemap hint falls back to default",
      robots: "User-agent: *\nAllow: /\nSitemap: https://unrelated.example/sitemap.xml",
      sitemapPath: "/sitemap.xml", robotsPass: true, sitemapPass: true,
    },
    {
      name: "protocol-relative off-origin sitemap hint is also ignored",
      robots: "User-agent: *\nAllow: /\nSitemap: //unrelated.example/sitemap.xml",
      sitemapPath: "/sitemap.xml", robotsPass: true, sitemapPass: true,
    },
    {
      name: "relative same-origin sitemap hint is honored",
      robots: "User-agent: *\nAllow: /\nSitemap: /maps/index.xml",
      sitemapPath: "/maps/index.xml", robotsPass: true, sitemapPass: true,
    },
    ...[
      "https:///auxiliary-fixture.example/wrong.xml",
      "https:/auxiliary-fixture.example/wrong.xml",
      "https:wrong.xml",
      "///auxiliary-fixture.example/wrong.xml",
      "/\\wrong.xml",
      "/wrong\u0000.xml",
    ].map((hint) => ({
      name: "malformed sitemap hint falls back: " + JSON.stringify(hint),
      robots: "User-agent: *\nAllow: /\nSitemap: " + hint,
      sitemapPath: "/sitemap.xml", robotsPass: true, sitemapPass: true,
    })),
    {
      name: "malformed sitemap hint does not hide a later safe hint",
      robots: "User-agent: *\nAllow: /\nSitemap: https:///auxiliary-fixture.example/wrong.xml\nSitemap: /maps/next.xml",
      sitemapPath: "/maps/next.xml", robotsPass: true, sitemapPass: true,
    },
    {
      name: "valid encoded same-origin sitemap hint is preserved",
      robots: "User-agent: *\nAllow: /\nSitemap: HTTPS://auxiliary-fixture.example/maps/site%20index.xml",
      sitemapPath: "/maps/site%20index.xml", robotsPass: true, sitemapPass: true,
    },
    {
      name: "valid protocol-relative same-origin sitemap hint is preserved",
      robots: "User-agent: *\nAllow: /\nSitemap: //auxiliary-fixture.example/maps/index.xml",
      sitemapPath: "/maps/index.xml", robotsPass: true, sitemapPass: true,
    },
    {
      name: "same-origin sitemap redirect cannot escape to an unrelated host",
      robots: "User-agent: *\nAllow: /\nSitemap: /redirect.xml",
      sitemapPath: "/redirect.xml", sitemapRedirect: true, robotsPass: true, sitemapPass: false,
    },
    {
      name: "robots redirect cannot escape to an unrelated host",
      robots: "",
      sitemapPath: "/sitemap.xml", robotsRedirect: true, robotsPass: false, sitemapPass: true,
    },
  ];
  try {
    for (const entry of cases) {
      const fetched: string[] = [];
      globalThis.fetch = async (input) => {
        const target = new URL(String(input));
        fetched.push(target.toString());
        assert.equal(target.origin, origin, entry.name + ": unexpected external fetch");
        if (target.pathname === "/") {
          return new Response(homepage, { headers: { "Content-Type": "text/html" } });
        }
        if (target.pathname === "/robots.txt") {
          if (entry.robotsRedirect) {
            return new Response(null, { status: 302, headers: { Location: "https://unrelated.example/robots.txt" } });
          }
          return new Response(entry.robots, { headers: { "Content-Type": "text/plain" } });
        }
        assert.equal(target.pathname, entry.sitemapPath, entry.name);
        if (entry.sitemapRedirect) {
          return new Response(null, { status: 302, headers: { Location: "https://unrelated.example/sitemap.xml" } });
        }
        return new Response("<urlset></urlset>", { headers: { "Content-Type": "application/xml" } });
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan(origin + "/", undefined, usage);
      assert.deepEqual(fetched, [origin + "/", origin + "/robots.txt", origin + entry.sitemapPath], entry.name);
      assert.equal(usage.requestCount, 3, entry.name + ": only the target host should be contacted");
      assert.equal(result.findings.find((finding) => finding.code === "robots_policy")?.status,
        entry.robotsPass ? "pass" : "fail", entry.name);
      assert.equal(result.findings.find((finding) => finding.code === "xml_sitemap")?.status,
        entry.sitemapPass ? "pass" : "fail", entry.name);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("sitemap readiness rejects embedded tags, truncated XML and error pages", async () => {
  const originalFetch = globalThis.fetch;
  const homepage = '<!doctype html><html lang="en"><head><title>Sitemap fixture site</title></head><body><h1>Welcome</h1></body></html>';
  const cases: Array<{ label: string; xml: string; pass: boolean; status?: number }> = [
    { label: "basic urlset", xml: "<urlset></urlset>", pass: true },
    { label: "XML declaration and namespace", xml: '<?xml version="1.0" encoding="UTF-8"?>\n<!-- mapped -->\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url></url></urlset>', pass: true },
    { label: "sitemap index", xml: '<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><sitemap></sitemap></sitemapindex>', pass: true },
    { label: "self-closing empty sitemap", xml: "<urlset/>", pass: true },
    { label: "XML stylesheet", xml: '<?xml version="1.0"?>\n<?xml-stylesheet type="text/xsl" href="/sitemap.xsl"?>\n<urlset></urlset>', pass: true },
    { label: "HTML error embeds urlset", xml: "<html><body><urlset></urlset></body></html>", pass: false },
    { label: "root only in comment", xml: "<!-- <urlset></urlset> -->", pass: false },
    { label: "text before root", xml: "Bad XML <urlset></urlset>", pass: false },
    { label: "truncated response", xml: "<urlset><url></url>", pass: false },
    { label: "wrong closing root", xml: "<urlset></sitemapindex>", pass: false },
    { label: "unclosed child before closing root", xml: "<urlset><url></urlset>", pass: false },
    { label: "mismatched nested closing tags", xml: "<urlset><url><loc></url></loc></urlset>", pass: false },
    { label: "unmatched child close", xml: "<sitemapindex></sitemap></sitemapindex>", pass: false },
    { label: "unfinished child start tag", xml: "<urlset><url</urlset>", pass: false },
    { label: "nested sitemap root", xml: "<urlset><urlset/></urlset>", pass: false },
    { label: "valid nested extension tags", xml: '<urlset xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"><url><loc>https://sitemap-fixture.example/</loc><image:image><image:loc data-note="a > b">https://sitemap-fixture.example/image.jpg</image:loc></image:image></url></urlset>', pass: true },
    { label: "valid self-closing child and trailing comment", xml: "<sitemapindex><sitemap/></sitemapindex><!-- done -->", pass: true },
    { label: "uppercase sitemap root", xml: "<URLSET></URLSET>", pass: false },
    { label: "mixed-case closing root", xml: "<urlset></URLSET>", pass: false },
    { label: "uppercase sitemap index", xml: "<SITEMAPINDEX/>", pass: false },
    { label: "mixed-case index close", xml: "<sitemapindex></sitemapIndex>", pass: false },
    { label: "concatenated sitemap documents", xml: "<urlset></urlset><urlset></urlset>", pass: false },
    { label: "second root after comment", xml: "<sitemapindex></sitemapindex><!-- boundary --><sitemapindex></sitemapindex>", pass: false },
    { label: "quoted delimiter in root attribute", xml: '<urlset data-note="a > b"></urlset>', pass: true },
    { label: "unquoted root attribute", xml: "<urlset xmlns=urn:fixture/>", pass: false },
    { label: "boolean root attribute", xml: "<urlset hidden></urlset>", pass: false },
    { label: "duplicate root attribute", xml: '<urlset xmlns="urn:first" xmlns="urn:second"/>', pass: false },
    { label: "missing attribute separator", xml: '<urlset a="1"b="2"/>', pass: false },
    { label: "malformed child attribute", xml: "<urlset><url rank=1/></urlset>", pass: false },
    { label: "duplicate extension attribute", xml: '<urlset><url><image:image rank="1" rank="2"/></url></urlset>', pass: false },
    { label: "space after self-closing slash", xml: "<urlset/ >", pass: false },
    { label: "valid namespaced and case-sensitive attributes", xml: "<urlset xmlns:image='urn:image' A='1' a='2' ><url><image:image image:note = 'a > b' /></url></urlset>", pass: true },
    { label: "valid XML attribute whitespace", xml: "<urlset\nxmlns = 'urn:fixture'\tdata-note=\"\"/>", pass: true },
    { label: "closing root lookalike in comment", xml: "<urlset><!-- </urlset> --><url/></urlset><!-- after -->", pass: true },
    { label: "closing root lookalike in CDATA", xml: "<urlset><url><![CDATA[</urlset>]]></url></urlset>", pass: true },
    { label: "closing root lookalike in processing instruction", xml: "<sitemapindex><?fixture </sitemapindex>?><sitemap/></sitemapindex>", pass: true },
    { label: "trailing HTML", xml: "<urlset></urlset><html></html>", pass: false },
    { label: "similarly named tag", xml: "<urlsetfake></urlsetfake>", pass: false },
    { label: "non-successful sitemap HTTP", xml: "<urlset></urlset>", status: 404, pass: false },
  ];
  try {
    for (const entry of cases) {
      const requests: string[] = [];
      globalThis.fetch = async (input) => {
        const pathname = new URL(String(input)).pathname;
        requests.push(pathname);
        if (pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (pathname === "/sitemap.xml") return new Response(entry.xml, {
          status: entry.status ?? 200,
          headers: { "Content-Type": "application/xml" },
        });
        assert.equal(pathname, "/", entry.label);
        return new Response(homepage, { headers: { "Content-Type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://sitemap-fixture.example/");
      const finding = result.findings.find((item) => item.code === "xml_sitemap");
      assert.ok(finding, entry.label);
      assert.equal(finding.status, entry.pass ? "pass" : "fail", entry.label);
      assert.equal(finding.awardedPoints, entry.pass ? 7 : 0, entry.label);
      assert.deepEqual(requests, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("robots readiness rejects HTML fallbacks and ignores hints from failed policies", async () => {
  const originalFetch = globalThis.fetch;
  const homepage = '<!doctype html><html lang="en"><head><title>Robots fallback fixture</title></head><body><h1>Home</h1></body></html>';
  const cases: Array<{
    label: string;
    robots: string;
    robotsPass: boolean;
    sitemapPath: string;
    status?: number;
    contentType?: string;
  }> = [
    {
      label: "plain robots with same-origin sitemap",
      robots: "User-agent: *\nAllow: /\nSitemap: /custom.xml",
      robotsPass: true, sitemapPath: "/custom.xml",
    },
    {
      label: "empty sitemap directive must not consume the next line",
      robots: "User-agent: *\nSitemap:\nAllow: /",
      robotsPass: true, sitemapPath: "/sitemap.xml",
    },
    {
      label: "comment-only sitemap hint is ignored",
      robots: "User-agent: *\nAllow: /\nSitemap: # not configured",
      robotsPass: true, sitemapPath: "/sitemap.xml",
    },
    {
      label: "later valid same-origin hint follows an off-origin hint",
      robots: "User-agent: *\nAllow: /\nSitemap: https://external.example/sitemap.xml\nSitemap: /custom.xml",
      robotsPass: true, sitemapPath: "/custom.xml",
    },
    {
      label: "credential-bearing hint is skipped",
      robots: "User-agent: *\nAllow: /\nSitemap: https://user:pass@robots-fallback.example/private.xml\nSitemap: /custom.xml",
      robotsPass: true, sitemapPath: "/custom.xml",
    },
    {
      label: "malformed multi-token hint is skipped",
      robots: "User-agent: *\nAllow: /\nSitemap: /broken.xml extra\nSitemap: /custom.xml",
      robotsPass: true, sitemapPath: "/custom.xml",
    },
    {
      label: "case, CRLF and trailing comments are accepted",
      robots: "User-agent: *\r\nAllow: /\r\n  SITEMAP: /custom.xml # preferred",
      robotsPass: true, sitemapPath: "/custom.xml",
    },
    {
      label: "first safe hint wins without extra requests",
      robots: "User-agent: *\nAllow: /\nSitemap: /custom.xml\nSitemap: /later.xml",
      robotsPass: true, sitemapPath: "/custom.xml",
    },
    {
      label: "valid empty robots resource",
      robots: "",
      robotsPass: true, sitemapPath: "/sitemap.xml",
    },
    {
      label: "JSON string containing a robots policy",
      robots: JSON.stringify("User-agent: *\nAllow: /\nSitemap: /spoof.xml"),
      robotsPass: false, sitemapPath: "/sitemap.xml",
    },
    {
      label: "JSON error string with BOM and misleading MIME",
      robots: "\uFEFF " + JSON.stringify("Missing robots.txt") + "\n",
      robotsPass: false, sitemapPath: "/sitemap.xml", contentType: "text/plain",
    },
    ...["null", "false", "true", "404", "-1.5e2"].map(robots => ({
      label: "JSON primitive fallback: " + robots,
      robots, robotsPass: false, sitemapPath: "/sitemap.xml",
    })),
    {
      label: "JSON-looking malformed line does not invalidate real robots directives",
      robots: "\"not JSON\nUser-agent: *\nAllow: /\nSitemap: /custom.xml",
      robotsPass: true, sitemapPath: "/custom.xml",
    },
    {
      label: "SPA HTML fallback with spoofed sitemap hint",
      robots: "<!doctype html>\n<html><body>not robots\nSitemap: /spoof.xml\n</body></html>",
      robotsPass: false, sitemapPath: "/sitemap.xml",
      contentType: "text/html",
    },
    {
      label: "HTML response mislabeled as plain text",
      robots: "  <html><body>\nSitemap: /spoof.xml\n</body></html>",
      robotsPass: false, sitemapPath: "/sitemap.xml",
      contentType: "text/plain",
    },
    {
      label: "HTML fallback with a UTF-8 BOM",
      robots: "\uFEFF\n<body>Missing robots.txt</body>",
      robotsPass: false, sitemapPath: "/sitemap.xml",
    },
    {
      label: "HTML fallback beginning with a comment",
      robots: "<!-- generated by the router -->\n<html><body>\nSitemap: /spoof.xml\n</body></html>",
      robotsPass: false, sitemapPath: "/sitemap.xml", contentType: "text/html",
    },
    {
      label: "comment-prefixed HTML with plain MIME",
      robots: "\uFEFF \n<!-- fallback -->\n<!doctype html><html>\nSitemap: /spoof.xml\n</html>",
      robotsPass: false, sitemapPath: "/sitemap.xml",
    },
    {
      label: "HTML error fragment without a document root",
      robots: "<div>Missing robots file\nSitemap: /spoof.xml\n</div>",
      robotsPass: false, sitemapPath: "/sitemap.xml",
    },
    {
      label: "HTML heading fragment without a document root",
      robots: " \n<H1>Not found</H1>\nSitemap: /spoof.xml",
      robotsPass: false, sitemapPath: "/sitemap.xml", contentType: "text/html",
    },
    {
      label: "HTML comment with spoofed sitemap but no document root",
      robots: "<!--\nSitemap: /spoof.xml\n-->",
      robotsPass: false, sitemapPath: "/sitemap.xml",
    },
    {
      label: "ordinary robots comment mentioning HTML remains valid",
      robots: "# <html> example, not markup\nUser-agent: *\nAllow: /\nSitemap: /custom.xml",
      robotsPass: true, sitemapPath: "/custom.xml",
    },
    {
      label: "404 robots body with a misleading directive",
      robots: "User-agent: *\nAllow: /\nSitemap: /spoof.xml",
      robotsPass: false, sitemapPath: "/sitemap.xml", status: 404,
    },
    {
      label: "a real plain-text robots body remains valid despite HTML MIME",
      robots: "User-agent: *\nAllow: /\nSitemap: /custom.xml",
      robotsPass: true, sitemapPath: "/custom.xml", contentType: "text/html",
    },
    {
      label: "wildcard disallow remains blocked",
      robots: "User-agent: *\nDisallow: /\nSitemap: /custom.xml",
      robotsPass: false, sitemapPath: "/custom.xml",
    },
  ];
  try {
    for (const entry of cases) {
      const requests: string[] = [];
      globalThis.fetch = async (input) => {
        const pathname = new URL(String(input)).pathname;
        requests.push(pathname);
        if (pathname === "/robots.txt") {
          return new Response(entry.robots, {
            status: entry.status ?? 200,
            headers: { "Content-Type": entry.contentType ?? "text/plain" },
          });
        }
        if (pathname === entry.sitemapPath) {
          return new Response("<urlset></urlset>", { headers: { "Content-Type": "application/xml" } });
        }
        assert.equal(pathname, "/", entry.label);
        return new Response(homepage, { headers: { "Content-Type": "text/html" } });
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan("https://robots-fallback.example/", undefined, usage);
      const finding = result.findings.find((item) => item.code === "robots_policy");
      assert.ok(finding, entry.label);
      assert.equal(finding.status, entry.robotsPass ? "pass" : "fail", entry.label);
      assert.equal(finding.awardedPoints, entry.robotsPass ? 7 : 0, entry.label);
      assert.deepEqual(requests, ["/", "/robots.txt", entry.sitemapPath], entry.label);
      assert.equal(usage.requestCount, 3, entry.label + ": no extra network calls");
      assert.equal(result.findings.find((item) => item.code === "xml_sitemap")?.status, "pass", entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("homepage meta robots noindex prevents a false indexing readiness pass", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://indexing-fixture.example";
  const cases: Array<{ label: string; head: string; blocked: boolean; body?: string }> = [
    { label: "quoted greater-than before robots attributes", head: '<meta data-note="x > y" name="robots" content="noindex">', blocked: true },
    { label: "single-quoted greater-than before bot directive", head: "<meta data-note='x > y' name='googlebot' content='none'>", blocked: true },
    { label: "tag inside another meta attribute is not a directive", head: "<meta name='description' content='<meta name=\"robots\" content=\"noindex\">'>", blocked: false },
    { label: "literal tag inside a title is not a directive", head: '<title>Example <meta name="robots" content="noindex"></title>', blocked: false },
    { label: "plain noindex", head: '<meta name="robots" content="noindex">', blocked: true },
    { label: "none is equivalent to noindex", head: '<meta name="robots" content="none">', blocked: true },
    { label: "mixed case and comma-separated directives", head: '<meta NAME="ROBOTS" CONTENT="follow, NoIndex">', blocked: true },
    { label: "attributes in reverse order", head: '<meta content="NOINDEX" name="robots">', blocked: true },
    { label: "later robots tag overrides initial index", head: '<meta name="robots" content="index"><meta name="robots" content="noindex">', blocked: true },
    { label: "follow and index remain indexable", head: '<meta name="robots" content="index,follow">', blocked: false },
    { label: "nofollow does not imply noindex", head: '<meta name="robots" content="nofollow">', blocked: false },
    { label: "Googlebot noindex blocks a major crawler", head: '<meta name="googlebot" content="noindex">', blocked: true },
    { label: "Bingbot none blocks a major crawler", head: '<meta name="BingBot" content="follow, NONE">', blocked: true },
    { label: "RecomviaBot noindex blocks scan crawler", head: '<meta name="recomviabot" content="NOINDEX">', blocked: true },
    { label: "unrelated crawler directive does not block major crawlers", head: '<meta name="otherbot" content="noindex">', blocked: false },
    { label: "Googlebot nofollow alone does not block indexing", head: '<meta name="googlebot" content="nofollow">', blocked: false },
    { label: "lookalike directive is not noindex", head: '<meta name="robots" content="noindexing">', blocked: false },
    { label: "comment is not an active robots directive", head: '<!-- <meta name="robots" content="noindex"> -->', blocked: false },
    { label: "body-only robots tag is not valid head metadata", head: "", body: '<meta name="robots" content="noindex">', blocked: false },
    { label: "script example is not an active robots directive", head: '<script>const example = \'<meta name="robots" content="noindex">\';</script>', blocked: false },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html lang="en"><head><title>Indexing fixture</title>' +
        entry.head + '</head><body><h1>Welcome</h1>' + (entry.body || "") + '</body></html>';
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = String(input);
        requested.push(url);
        const pathname = new URL(url).pathname;
        if (pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
        assert.equal(pathname, "/", entry.label);
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan(origin + "/", undefined, usage);
      const finding = result.findings.find((item) => item.code === "robots_policy");
      assert.ok(finding, entry.label);
      assert.equal(finding.status, entry.blocked ? "fail" : "pass", entry.label);
      assert.equal(finding.awardedPoints, entry.blocked ? 0 : 7, entry.label);
      assert.equal(finding.sourceUrl, entry.blocked ? origin + "/" : origin + "/robots.txt", entry.label);
      if (entry.blocked) assert.match(finding.evidence, /meta robots requests noindex\/none/, entry.label);
      assert.deepEqual(requested, [origin + "/", origin + "/robots.txt", origin + "/sitemap.xml"], entry.label);
      assert.equal(usage.requestCount, 3, entry.label + ": no additional network work");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("homepage X-Robots-Tag blocks a false indexing readiness pass without extra requests", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://header-indexing.example";
  const html = '<!doctype html><html lang="en"><head><title>Header indexation fixture</title></head><body><h1>Home</h1></body></html>';
  const cases: Array<{ label: string; header: string; blocked: boolean }> = [
    { label: "global noindex", header: "noindex", blocked: true },
    { label: "global valued max-snippet before noindex", header: "max-snippet: 0, noindex", blocked: true },
    { label: "global image preview before none", header: "max-image-preview: large, none", blocked: true },
    { label: "global video preview before noindex", header: "MAX-VIDEO-PREVIEW: -1, NoIndex", blocked: true },
    { label: "global expiry before noindex", header: "unavailable_after: 25 Jun 2030 15:00:00 GMT, noindex", blocked: true },
    { label: "named relevant scope survives valued directive", header: "googlebot: follow, max-snippet: 10, noindex", blocked: true },
    { label: "unrelated scope survives valued directive", header: "otherbot: follow, max-image-preview: standard, noindex", blocked: false },
    { label: "named scope changes after valued directive", header: "otherbot: follow, max-snippet: 0, bingbot: none", blocked: true },
    { label: "valued directives alone do not block indexing", header: "max-snippet: 0, max-video-preview: 0, max-image-preview: none", blocked: false },
    { label: "global none", header: "none", blocked: true },
    { label: "mixed case and multiple directives", header: "nofollow, NoIndex", blocked: true },
    { label: "global directive before named crawler", header: "noindex, googlebot: index", blocked: true },
    { label: "named Googlebot noindex only", header: "googlebot: noindex", blocked: true },
    { label: "Googlebot scope continues through comma directives", header: "googlebot: nofollow, noindex", blocked: true },
    { label: "named bot has more than one directive", header: "googlebot: noindex, nofollow", blocked: true },
    { label: "multiple named bots block indexing", header: "googlebot: noindex, bingbot: none", blocked: true },
    { label: "Bingbot none without global noindex", header: "BiNgBoT: none", blocked: true },
    { label: "RecomviaBot noindex without global noindex", header: "recomviabot: noindex", blocked: true },
    { label: "other crawler noindex is not a blocker", header: "otherbot: noindex", blocked: false },
    { label: "other crawler scope does not leak", header: "otherbot: noindex, nofollow, googlebot: index", blocked: false },
    { label: "named bot has lookalike directive", header: "googlebot: noindexing", blocked: false },
    { label: "ordinary index and follow", header: "index, follow", blocked: false },
    { label: "noindex substring is not a directive", header: "noindexing", blocked: false },
    { label: "none substring is not a directive", header: "nonetheless", blocked: false },
    { label: "non-indexing directive", header: "noarchive", blocked: false },
    { label: "empty header", header: "", blocked: false },
  ];
  try {
    for (const entry of cases) {
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = String(input);
        requested.push(url);
        const path = new URL(url).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        assert.equal(path, "/", entry.label);
        return new Response(html, {
          headers: { "Content-Type": "text/html", "X-Robots-Tag": entry.header },
        });
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan(origin + "/", undefined, usage);
      const finding = result.findings.find((item) => item.code === "robots_policy");
      assert.ok(finding, entry.label);
      assert.equal(finding.status, entry.blocked ? "fail" : "pass", entry.label);
      assert.equal(finding.awardedPoints, entry.blocked ? 0 : 7, entry.label);
      assert.equal(finding.sourceUrl, entry.blocked ? origin + "/" : origin + "/robots.txt", entry.label);
      if (entry.blocked) assert.ok(finding.evidence.includes("X-Robots-Tag requests noindex/none"), entry.label);
      assert.deepEqual(requested, [origin + "/", origin + "/robots.txt", origin + "/sitemap.xml"], entry.label);
      assert.equal(usage.requestCount, 3, entry.label + ": no extra network requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("canonical readiness counts only active head links, not HTML examples or body tags", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://canonical-fixture.example";
  const valid = '<link rel="canonical" href="/actual">';
  const cases: Array<{ label: string; head: string; body?: string; expected?: string; prefix?: string }> = [
    { label: "head relative canonical", head: valid, expected: origin + "/actual" },
    { label: "absolute canonical", head: '<link href="https://canonical-fixture.example/absolute" rel="alternate canonical">', expected: origin + "/absolute" },
    { label: "same-origin query canonical", head: '<link rel="canonical" href="/article?lang=ar">', expected: origin + "/article?lang=ar" },
    { label: "same-origin protocol-relative canonical", head: '<link rel="canonical" href="//canonical-fixture.example/article">', expected: origin + "/article" },
    { label: "absolute canonical missing authority separator", head: '<link rel="canonical" href="https:canonical-fixture.example/article">' },
    { label: "absolute canonical with extra slash", head: '<link rel="canonical" href="https:///canonical-fixture.example/article">' },
    { label: "absolute canonical with one slash", head: '<link rel="canonical" href="https:/canonical-fixture.example/article">' },
    { label: "protocol-relative canonical with extra slash", head: '<link rel="canonical" href="///canonical-fixture.example/article">' },
    { label: "raw backslash in canonical", head: '<link rel="canonical" href="/article\\name">' },
    { label: "entity-encoded tab in canonical", head: '<link rel="canonical" href="/article&#9;name">' },
    { label: "unencoded space in canonical", head: '<link rel="canonical" href="/article name">' },
    { label: "encoded space in canonical", head: '<link rel="canonical" href="/article%20name">', expected: origin + "/article%20name" },
    { label: "encoded backslash in canonical", head: '<link rel="canonical" href="/article%5Cname">', expected: origin + "/article%5Cname" },
    { label: "relative canonical path", head: '<link rel="canonical" href="article">', expected: origin + "/article" },
    { label: "external base changes relative canonical origin", head: '<base href="https://other.example/"><link rel="canonical" href="article">' },
    { label: "external base also changes root-relative canonical origin", head: '<base href="//other.example/"><link rel="canonical" href="/article">' },
    { label: "same-origin base changes canonical directory", head: '<base href="/docs/"><link rel="canonical" href="article">', expected: origin + "/docs/article" },
    { label: "absolute canonical ignores external base", head: '<base href="https://other.example/"><link rel="canonical" href="' + origin + '/article">', expected: origin + "/article" },
    { label: "first base with href wins", head: '<base target="_blank"><base href="/docs/"><base href="https://other.example/"><link rel="canonical" href="article">', expected: origin + "/docs/article" },
    { label: "later local base cannot override first external base", head: '<base href="https://other.example/"><base href="/docs/"><link rel="canonical" href="article">' },
    { label: "empty base uses page URL and still wins", head: '<base href=""><base href="https://other.example/"><link rel="canonical" href="article">', expected: origin + "/article" },
    { label: "inert base does not affect canonical", head: '<template><base href="https://other.example/"></template><!-- <base href="https://other.example/"> --><link rel="canonical" href="article">', expected: origin + "/article" },
    { label: "base after canonical still defines document base", head: '<link rel="canonical" href="article"><base href="/docs/">', expected: origin + "/docs/article" },
    { label: "malformed base cannot earn relative canonical credit", head: '<base href="https:///other.example/"><link rel="canonical" href="/article">' },
    { label: "unsafe base cannot earn relative canonical credit", head: '<base href="javascript:alert(1)"><link rel="canonical" href="/article">' },
    { label: "external syndication canonical does not credit the local site", head: '<link rel="canonical" href="https://original-publisher.example/article">' },
    { label: "external protocol-relative canonical", head: '<link rel="canonical" href="//other.example/page">' },
    { label: "lookalike subdomain is another origin", head: '<link rel="canonical" href="https://blog.canonical-fixture.example/">' },
    { label: "http canonical downgrades the https origin", head: '<link rel="canonical" href="http://canonical-fixture.example/article">' },
    { label: "external canonical with matching path", head: '<link rel="canonical" href="https://other.example/">' },
    { label: "case-insensitive rel", head: '<link REL="CANONICAL" HREF="/case">', expected: origin + "/case" },
    { label: "commented-out canonical", head: '<!-- ' + valid + ' -->' },
    { label: "script string example", head: '<script>const example = \'<link rel="canonical" href="/fake">\';</script>' },
    { label: "style example", head: '<style>/* <link rel="canonical" href="/fake"> */</style>' },
    { label: "template element", head: '<template><link rel="canonical" href="/fake"></template>' },
    { label: "noscript example", head: '<noscript><link rel="canonical" href="/fake"></noscript>' },
    { label: "body-only canonical", head: "", body: valid },
    { label: "head missing closing tag", head: valid, prefix: "<head>" },
    { label: "unsafe scheme", head: '<link rel="canonical" href="javascript:alert(1)">' },
    { label: "fragment-only href", head: '<link rel="canonical" href="#home">' },
    { label: "fake head inside HTML comment", head: valid, prefix: '<!-- <head><link rel="canonical" href="/fake"></head> -->', expected: origin + "/actual" },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html lang="en">' + (entry.prefix || "") +
        (entry.prefix === "<head>" ? "" : "<head>") +
        '<title>Canonical readiness fixture</title>' + entry.head +
        (entry.prefix === "<head>" ? "" : "</head>") +
        '<body><h1>Home</h1>' + (entry.body || "") + '</body></html>';
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = String(input);
        requested.push(url);
        const path = new URL(url).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        assert.equal(path, "/", entry.label);
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan(origin + "/", undefined, usage);
      const finding = result.findings.find((row) => row.code === "canonical");
      assert.ok(finding, entry.label);
      assert.equal(finding.status, entry.expected ? "pass" : "fail", entry.label);
      assert.equal(finding.awardedPoints, entry.expected ? 7 : 0, entry.label);
      if (entry.expected) assert.equal(finding.evidence, entry.expected, entry.label);
      else assert.equal(finding.evidence, "Canonical link is missing or invalid.", entry.label);
      assert.deepEqual(requested, [origin + "/", origin + "/robots.txt", origin + "/sitemap.xml"], entry.label);
      assert.equal(usage.requestCount, 3, entry.label + ": no extra network requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("canonical readiness rejects duplicate active head hints without counting inert examples", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://canonical-duplicates.example";
  const valid = '<link rel="canonical" href="/primary">';
  const cases = [
    { label: "one valid canonical", head: valid, pass: true },
    { label: "conflicting canonical", head: valid + '<link rel="canonical" href="/other">', pass: false },
    { label: "identical duplicate canonical", head: valid + valid, pass: false },
    { label: "invalid second canonical", head: valid + '<link rel="canonical" href="javascript:alert(1)">', pass: false },
    { label: "empty first canonical", head: '<link rel="canonical" href="">' + valid, pass: false },
    { label: "canonical combined with alternate rel", head: valid + '<link rel="alternate canonical" href="/other">', pass: false },
    { label: "different noncanonical link is harmless", head: valid + '<link rel="alternate" href="/ar">', pass: true },
    { label: "commented-out duplicate is inert", head: valid + '<!-- ' + valid + ' -->', pass: true },
    { label: "template duplicate is inert", head: valid + '<template>' + valid + '</template>', pass: true },
  ];
  try {
    for (const entry of cases) {
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        requested.push(url.pathname);
        if (url.pathname === "/robots.txt") return new Response("User-agent: *\\nAllow: /");
        if (url.pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
        assert.equal(url.pathname, "/", entry.label);
        return new Response(
          '<!doctype html><html lang="en"><head><title>Duplicate canonical fixture</title>' +
            entry.head + '</head><body><h1>Home</h1></body></html>',
          { headers: { "content-type": "text/html" } },
        );
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan(origin + "/", undefined, usage);
      const finding = result.findings.find((row) => row.code === "canonical");
      assert.ok(finding, entry.label);
      assert.equal(finding.status, entry.pass ? "pass" : "fail", entry.label);
      assert.equal(finding.awardedPoints, entry.pass ? 7 : 0, entry.label);
      if (entry.pass) assert.equal(finding.evidence, origin + "/primary", entry.label);
      assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
      assert.equal(usage.requestCount, 3, entry.label + ": no extra network requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness accepts only one active title in the document head", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://title-readiness.example";
  const realTitle = "Northstar analytics and demand planning";
  const titleTag = "<title>" + realTitle + "</title>";
  const page = (head: string, body = "<h1>Northstar</h1>") =>
    '<!doctype html><html lang="en"><head>' + head + "</head><body>" + body + "</body></html>";
  const cases: Array<{ label: string; html: string; points: number; title?: string }> = [
    { label: "one active head title", html: page(titleTag), points: 7, title: realTitle },
    { label: "case-insensitive title tag", html: page("<TITLE>" + realTitle + "</TITLE>"), points: 7, title: realTitle },
    { label: "HTML entities decoded", html: page("<title>Northstar &amp; partners official website</title>"), points: 7, title: "Northstar & partners" },
    { label: "short active title stays partial", html: page("<title>Short</title>"), points: 4, title: "Short" },
    { label: "overlong active title stays partial", html: page("<title>" + "A".repeat(75) + "</title>"), points: 4 },
    { label: "HTML comment is not a title", html: page("<!-- " + titleTag + " -->"), points: 0 },
    { label: "title in script example is ignored", html: page("<script>const example = '" + titleTag + "';</script>"), points: 0 },
    { label: "title in style example is ignored", html: page("<style>" + titleTag + "</style>"), points: 0 },
    { label: "template example is ignored", html: page("<template>" + titleTag + "</template>"), points: 0 },
    { label: "noscript example is ignored", html: page("<noscript>" + titleTag + "</noscript>"), points: 0 },
    { label: "body-only title is ignored", html: page("", titleTag + "<h1>Northstar</h1>"), points: 0 },
    { label: "title before document head is ignored", html: titleTag + page(""), points: 0 },
    { label: "commented fake head is ignored", html: "<!-- <head>" + titleTag + "</head> -->" + page(""), points: 0 },
    { label: "unclosed head does not earn title points", html: '<!doctype html><html><head>' + titleTag + "<body>Hi</body></html>", points: 0 },
    { label: "identical duplicate titles are ambiguous", html: page(titleTag + titleTag), points: 0 },
    { label: "conflicting duplicate titles are ambiguous", html: page(titleTag + "<title>Other legitimate-looking title</title>"), points: 0 },
    { label: "inert duplicate is harmless", html: page(titleTag + "<!-- " + titleTag + " -->"), points: 7, title: realTitle },
    { label: "body title does not override active head", html: page(titleTag, titleTag), points: 7, title: realTitle },
  ];
  try {
    for (const entry of cases) {
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = String(input);
        requested.push(url);
        const path = new URL(url).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        assert.equal(path, "/", entry.label);
        return new Response(entry.html, { headers: { "Content-Type": "text/html" } });
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan(origin + "/", undefined, usage);
      const finding = result.findings.find((row) => row.code === "title");
      assert.ok(finding, entry.label);
      assert.equal(finding.awardedPoints, entry.points, entry.label);
      assert.equal(finding.status, entry.points === 7 ? "pass" : entry.points === 4 ? "partial" : "fail", entry.label);
      if (entry.title) assert.ok(finding.evidence.includes(entry.title), entry.label);
      else if (entry.points === 0) assert.equal(finding.evidence, "No title element was found.", entry.label);
      assert.deepEqual(requested, [origin + "/", origin + "/robots.txt", origin + "/sitemap.xml"], entry.label);
      assert.equal(usage.requestCount, 3, entry.label + ": no additional network requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness rejects duplicate active SEO meta and Open Graph declarations", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://meta-duplicates.example";
  const description = "Northstar Analytics provides clear forecasting, reliable business intelligence, and practical recommendations for growing teams.";
  const descTag = '<meta name="description" content="' + description + '">';
  const ogTitle = '<meta property="og:title" content="Northstar Analytics overview">';
  const ogDescription = '<meta property="og:description" content="Insights and forecasting services">';
  const ogTags = ogTitle + ogDescription;
  const cases: Array<{
    label: string; head: string; body?: string; descriptionPoints: number; ogPoints: number;
  }> = [
    { label: "one of each active field", head: descTag + ogTags, descriptionPoints: 7, ogPoints: 6 },
    { label: "greater-than in quoted description is preserved", head: '<meta name="description" content="' + description + ' >">' + ogTags, descriptionPoints: 7, ogPoints: 6 },
    { label: "greater-than before Open Graph attributes", head: descTag + '<meta data-note="x > y" property="og:title" content="Overview">' + ogDescription, descriptionPoints: 7, ogPoints: 6 },
    { label: "embedded fake description is not a duplicate", head: descTag + "<meta name='keywords' content='<meta name=\"description\" content=\"Fake\">'>" + ogTags, descriptionPoints: 7, ogPoints: 6 },

    { label: "same description twice", head: descTag + descTag + ogTags, descriptionPoints: 0, ogPoints: 6 },
    { label: "conflicting descriptions", head: descTag + '<meta name="description" content="Different description">' + ogTags, descriptionPoints: 0, ogPoints: 6 },
    { label: "empty first description", head: '<meta name="description" content="">' + descTag + ogTags, descriptionPoints: 0, ogPoints: 6 },
    { label: "empty second description", head: descTag + '<meta name="description">' + ogTags, descriptionPoints: 0, ogPoints: 6 },
    { label: "duplicate identical og title", head: descTag + ogTags + ogTitle, descriptionPoints: 7, ogPoints: 0 },
    { label: "conflicting og description", head: descTag + ogTags + '<meta property="og:description" content="Another summary">', descriptionPoints: 7, ogPoints: 0 },
    { label: "missing og description", head: descTag + ogTitle, descriptionPoints: 7, ogPoints: 0 },
    { label: "short single description remains partial", head: '<meta name="description" content="Short">' + ogTags, descriptionPoints: 4, ogPoints: 6 },
    { label: "commented duplicate is inert", head: descTag + '<!-- ' + descTag + ' -->' + ogTags, descriptionPoints: 7, ogPoints: 6 },
    { label: "template duplicate is inert", head: descTag + '<template>' + descTag + '</template>' + ogTags, descriptionPoints: 7, ogPoints: 6 },
    { label: "script example is inert", head: descTag + '<script>const example = "' + descTag + '";</script>' + ogTags, descriptionPoints: 7, ogPoints: 6 },
    { label: "body-only duplicate does not count", head: descTag + ogTags, body: descTag + ogTitle, descriptionPoints: 7, ogPoints: 6 },
    { label: "different meta key is harmless", head: descTag + ogTags + '<meta name="keywords" content="analytics">', descriptionPoints: 7, ogPoints: 6 },
  ];
  try {
    for (const entry of cases) {
      const fetched: string[] = [];
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        fetched.push(url.pathname);
        if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (url.pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
        assert.equal(url.pathname, "/", entry.label);
        return new Response(
          '<!doctype html><html lang="en"><head><title>Northstar Analytics overview</title>' +
            entry.head + '</head><body><h1>Northstar Analytics</h1>' + (entry.body || "") + '</body></html>',
          { headers: { "Content-Type": "text/html" } },
        );
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan(origin + "/", undefined, usage);
      const metaFinding = result.findings.find((row) => row.code === "meta_description");
      const ogFinding = result.findings.find((row) => row.code === "open_graph");
      assert.ok(metaFinding, entry.label);
      assert.ok(ogFinding, entry.label);
      assert.equal(metaFinding.awardedPoints, entry.descriptionPoints, entry.label);
      assert.equal(ogFinding.awardedPoints, entry.ogPoints, entry.label);
      if (!entry.descriptionPoints) assert.equal(metaFinding.evidence, "No meta description was found.", entry.label);
      assert.deepEqual(fetched, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
      assert.equal(usage.requestCount, 3, entry.label + ": no additional crawl requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("robots readiness evaluates the scanned URL path, with specific Allow rules taking precedence", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://robots-path.example";
  const page = '<!doctype html><html lang="en"><head><title>Robots path example</title></head><body><h1>Page</h1></body></html>';
  const cases: Array<{ label: string; path: string; robots: string; blocked: boolean }> = [
    { label: "specific path blocked", path: "/private/report", robots: "User-agent: *\nDisallow: /private", blocked: true },
    { label: "prefix matching follows robots conventions", path: "/private2", robots: "User-agent: *\nDisallow: /private", blocked: true },
    { label: "unrelated path remains allowed", path: "/public", robots: "User-agent: *\nDisallow: /private", blocked: false },
    { label: "robots paths are case-sensitive", path: "/Private", robots: "User-agent: *\nDisallow: /private", blocked: false },
    { label: "matching uppercase path is blocked", path: "/Private", robots: "User-agent: *\nDisallow: /Private", blocked: true },
    { label: "more-specific allow wins", path: "/private/open", robots: "User-agent: *\nDisallow: /private\nAllow: /private/open", blocked: false },
    { label: "more-specific disallow wins", path: "/private/open", robots: "User-agent: *\nAllow: /private\nDisallow: /private/open", blocked: true },
    { label: "equal specificity allow wins", path: "/private", robots: "User-agent: *\nDisallow: /private\nAllow: /private", blocked: false },
    { label: "root disallow remains enforced", path: "/anything", robots: "User-agent: *\nDisallow: /\nAllow: /special", blocked: true },
    { label: "root exception is allowed", path: "/special", robots: "User-agent: *\nDisallow: /\nAllow: /special", blocked: false },
    { label: "end-anchored rule matches exact path", path: "/private", robots: "User-agent: *\nDisallow: /private$", blocked: true },
    { label: "end-anchored rule does not match descendants", path: "/private/page", robots: "User-agent: *\nDisallow: /private$", blocked: false },
    { label: "literal dollar makes denial more specific than wildcard allow", path: "/a$b", robots: "User-agent: *\nDisallow: /a$b\nAllow: /a*b", blocked: true },
    { label: "literal dollar in query remains part of denial specificity", path: "/search?q=$value", robots: "User-agent: *\nAllow: /search?q=*value\nDisallow: /search?q=$value", blocked: true },
    { label: "literal dollar plus terminal anchor counts only literal octet", path: "/a$b", robots: "User-agent: *\nDisallow: /a$b$\nAllow: /a*b", blocked: true },
    { label: "terminal anchor alone does not increase specificity", path: "/private", robots: "User-agent: *\nDisallow: /private$\nAllow: /private", blocked: false },
    { label: "equal literal dollar rules retain allow tie break", path: "/a$b", robots: "User-agent: *\nDisallow: /a$b\nAllow: /a$b", blocked: false },
    { label: "wildcard pattern blocks matching path", path: "/articles/private/info", robots: "User-agent: *\nDisallow: /*/private/", blocked: true },
    { label: "wildcard pattern leaves other paths accessible", path: "/articles/public/info", robots: "User-agent: *\nDisallow: /*/private/", blocked: false },
    { label: "named bot rule cannot block general crawler", path: "/private", robots: "User-agent: ExampleBot\nDisallow: /private\nUser-agent: *\nAllow: /", blocked: false },
    { label: "consecutive wildcard group agents respected", path: "/private", robots: "User-agent: ExampleBot\nUser-agent: *\nDisallow: /private", blocked: true },
    { label: "path query can be blocked by robots", path: "/search?q=private", robots: "User-agent: *\nDisallow: /search?*", blocked: true },
    { label: "empty Disallow is not a ban", path: "/public", robots: "User-agent: *\nDisallow:", blocked: false },
    { label: "blank line before rule does not discard the agent", path: "/private", robots: "User-agent: *\n\nDisallow: /private", blocked: true },
    { label: "comment before named rule preserves the agent", path: "/private", robots: "User-agent: Googlebot\n# Private content\nDisallow: /private", blocked: true },
    { label: "comment between rules preserves a specific allow", path: "/private/open", robots: "User-agent: *\nDisallow: /private\n# Public exception\nAllow: /private/open", blocked: false },
    { label: "blank line between rules preserves a specific denial", path: "/private/open", robots: "User-agent: *\nAllow: /private\n\nDisallow: /private/open", blocked: true },
    { label: "blank line between agents preserves shared rules", path: "/private", robots: "User-agent: Googlebot\n\nUser-agent: ExampleBot\nDisallow: /private", blocked: true },
    { label: "CRLF and whitespace-only lines preserve rules", path: "/private", robots: "User-agent: Bingbot\r\n \t\r\nDisallow: /private", blocked: true },
    { label: "CR-only wildcard denial is enforced", path: "/private", robots: "User-agent: *\rDisallow: /private", blocked: true },
    { label: "CR-only named denial overrides general allow", path: "/private", robots: "User-agent: *\rAllow: /\rUser-agent: Googlebot\rDisallow: /private", blocked: true },
    { label: "CR-only specific allow overrides broader denial", path: "/private/open", robots: "User-agent: *\rDisallow: /\rAllow: /private/open", blocked: false },
    { label: "mixed line endings preserve comment boundaries", path: "/private", robots: "User-agent: Bingbot\r\n# comment\rDisallow: /private\n", blocked: true },
    { label: "CR-only unrelated crawler is ignored", path: "/private", robots: "User-agent: ExampleBot\rDisallow: /\rUser-agent: *\rAllow: /", blocked: false },
    { label: "new agent after a rule still begins a distinct group", path: "/private", robots: "User-agent: ExampleBot\nDisallow: /private\n\n# Public policy\nUser-agent: *\nAllow: /", blocked: false },
    { label: "empty agent cannot discard later denial", path: "/private", robots: "User-agent: *\nAllow: /\nUser-agent:\nDisallow: /private", blocked: true },
    { label: "comment-only agent cannot discard later allowance", path: "/public", robots: "User-agent: *\nDisallow: /\nUser-agent: # missing agent\nAllow: /public", blocked: false },
    { label: "blank named-agent directive preserves specific denial", path: "/private", robots: "User-agent: *\nAllow: /\nUser-agent: Googlebot\nAllow: /\nUser-agent: \t\nDisallow: /private", blocked: true },
    { label: "valid agent following empty directive still starts distinct group", path: "/private", robots: "User-agent: ExampleBot\nDisallow: /private\nUser-agent:\nUser-agent: *\nAllow: /", blocked: false },
    { label: "empty agent at start does not attach orphan rules to valid group", path: "/private", robots: "User-agent:\nDisallow: /private\nUser-agent: *\nAllow: /", blocked: false },
  ];
  try {
    for (const entry of cases) {
      const fetched: string[] = [];
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        fetched.push(url.pathname);
        if (url.pathname === "/robots.txt") return new Response(entry.robots, { headers: { "Content-Type": "text/plain" } });
        if (url.pathname === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "Content-Type": "application/xml" } });
        assert.equal(url.pathname + url.search, entry.path, entry.label);
        return new Response(page, { headers: { "Content-Type": "text/html" } });
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan(origin + entry.path, undefined, usage);
      const finding = result.findings.find((item) => item.code === "robots_policy");
      assert.ok(finding, entry.label);
      assert.equal(finding.status, entry.blocked ? "fail" : "pass", entry.label);
      assert.equal(finding.awardedPoints, entry.blocked ? 0 : 7, entry.label);
      assert.deepEqual(fetched, [new URL(origin + entry.path).pathname, "/robots.txt", "/sitemap.xml"], entry.label);
      assert.equal(usage.requestCount, 3, entry.label + ": unchanged bounded network budget");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("partial auxiliary documents cannot earn robots or sitemap readiness points", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://partial-auxiliary.example";
  const homepage = '<!doctype html><html lang="en"><head><title>Auxiliary response fixture</title></head><body><h1>Welcome</h1></body></html>';
  const robots = "User-agent: *\nAllow: /";
  const sitemap = "<urlset><url><loc>https://partial-auxiliary.example/</loc></url></urlset>";
  const cases = [
    { label: "complete documents", robotsStatus: 200, sitemapStatus: 200, robotsPass: true, sitemapPass: true },
    { label: "partial robots policy", robotsStatus: 206, sitemapStatus: 200, robotsPass: false, sitemapPass: true },
    { label: "empty no-content robots policy", robotsStatus: 204, sitemapStatus: 200, robotsPass: false, sitemapPass: true },
    { label: "partial sitemap with a syntactically complete XML fragment", robotsStatus: 200, sitemapStatus: 206, robotsPass: true, sitemapPass: false },
    { label: "asynchronous sitemap is not a completed document", robotsStatus: 200, sitemapStatus: 202, robotsPass: true, sitemapPass: false },
    { label: "both auxiliary documents partial", robotsStatus: 206, sitemapStatus: 206, robotsPass: false, sitemapPass: false },
  ];
  try {
    for (const entry of cases) {
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        requested.push(url.pathname);
        if (url.pathname === "/robots.txt") {
          return new Response(entry.robotsStatus === 204 ? null : robots, {
            status: entry.robotsStatus,
            headers: { "Content-Type": "text/plain" },
          });
        }
        if (url.pathname === "/sitemap.xml") {
          return new Response(sitemap, {
            status: entry.sitemapStatus,
            headers: { "Content-Type": "application/xml" },
          });
        }
        assert.equal(url.pathname, "/", entry.label);
        return new Response(homepage, { headers: { "Content-Type": "text/html" } });
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      const result = await runLiveReadinessScan(origin + "/", undefined, usage);
      const robotsFinding = result.findings.find((finding) => finding.code === "robots_policy");
      const sitemapFinding = result.findings.find((finding) => finding.code === "xml_sitemap");
      assert.equal(robotsFinding?.status, entry.robotsPass ? "pass" : "fail", entry.label);
      assert.equal(robotsFinding?.awardedPoints, entry.robotsPass ? 7 : 0, entry.label);
      assert.equal(sitemapFinding?.status, entry.sitemapPass ? "pass" : "fail", entry.label);
      assert.equal(sitemapFinding?.awardedPoints, entry.sitemapPass ? 7 : 0, entry.label);
      assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
      assert.equal(usage.requestCount, 3, entry.label + ": no extra requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("HTTP 200 HTML placeholders cannot earn readiness points or trigger auxiliary requests", async () => {
  const originalFetch = globalThis.fetch;
  const validPage = '<!doctype html><html lang="en"><head><title>Actual homepage</title></head><body><h1>Real content</h1></body></html>';
  const cases = [
    { label: "empty HTML body", html: "", valid: false },
    { label: "whitespace HTML body", html: " \n\t ", valid: false },
    { label: "plain text mislabeled HTML", html: "Service is temporarily unavailable", valid: false },
    { label: "JSON object mislabeled HTML", html: JSON.stringify({ html: validPage }), valid: false },
    { label: "JSON array mislabeled HTML", html: JSON.stringify([validPage]), valid: false },
    { label: "JSON string mislabeled HTML", html: JSON.stringify(validPage), valid: false },
    { label: "JSON object with application/json MIME", html: JSON.stringify({ html: validPage }), valid: false, contentType: "application/json" },
    { label: "real HTML after non-JSON text", html: "[notice] " + validPage, valid: true },
    { label: "doctype without a document", html: "<!doctype html>", valid: false },
    { label: "commented-out fake document", html: "<!-- " + validPage + " -->", valid: false },
    { label: "inert script containing fake document", html: "<script>const demo = " + JSON.stringify(validPage) + ";</script>", valid: false },
    { label: "inert template containing fake document", html: "<template>" + validPage + "</template>", valid: false },
    { label: "document example inside a quoted attribute", html: '<div data-example="<html><head></head><body></body></html>">Example</div>', valid: false },
    { label: "custom element prefix", html: "<html-example><head-example/><body-example/></html-example>", valid: false },
    { label: "nested inert template", html: "<template><template></template>" + validPage + "</template>", valid: false },
    { label: "unclosed comment", html: "<!-- " + validPage, valid: false },
    // RCDATA ends at the first matching end tag, so do not embed another </title> in the inert fixture.
    { label: "title containing literal document example", html: "<title><html><head></head><body>Example</body></html></title>", valid: false },
    { label: "real body after title closes", html: "<title><html>Example</title><body><h1>Real content</h1></body>", valid: true },
    { label: "unclosed title containing literal document example", html: "<title><html><head></head><body>Example</body></html>", valid: false },
    { label: "closing tags alone", html: "</head></body></html>", valid: false },
    { label: "real document after inert example", html: '<template><template></template><html></html></template>' + validPage, valid: true },
    { label: "real HTML document", html: validPage, valid: true },
    { label: "valid optional html root omitted", html: "<head><title>Valid page</title></head><body><h1>Valid content</h1></body>", valid: true },
  ];
  try {
    for (const entry of cases) {
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        requested.push(url.pathname);
        if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (url.pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
        assert.equal(url.pathname, "/", entry.label);
        return new Response(entry.html, { status: 200, headers: { "Content-Type": entry.contentType ?? "text/html" } });
      };
      const usage = { requestCount: 0, bytesFetched: 0 };
      if (entry.valid) {
        const result = await runLiveReadinessScan("https://html-status.example/", undefined, usage);
        assert.equal(result.findings.find((row) => row.code === "page_access")?.awardedPoints, 15, entry.label);
        assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
        assert.equal(usage.requestCount, 3, entry.label);
      } else {
        await assert.rejects(
          runLiveReadinessScan("https://html-status.example/", undefined, usage),
          /did not return an HTML webpage/,
          entry.label,
        );
        assert.deepEqual(requested, ["/"], entry.label);
        assert.equal(usage.requestCount, 1, entry.label);
      }
    }
    globalThis.fetch = async (input) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /");
      if (pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
      return new Response(validPage, { headers: { "Content-Type": "text/plain" } });
    };
    const realMarkupWithoutHtmlMime = await runLiveReadinessScan("https://html-status.example/");
    assert.equal(realMarkupWithoutHtmlMime.findings.find((row) => row.code === "page_access")?.awardedPoints, 15);
    for (const html of [
      '<div data-example="<html>"></div><body>Not a declared HTML document</body>',
      "<template><!doctype html></template><body>Plain response</body>",
    ]) {
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        requested.push(new URL(String(input)).pathname);
        return new Response(html, { headers: { "Content-Type": "text/plain" } });
      };
      await assert.rejects(runLiveReadinessScan("https://html-status.example/"), /did not return an HTML webpage/);
      assert.deepEqual(requested, ["/"]);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("unusable HTTP homepage responses cancel their streams before reading", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const status of [202, 206, 403, 429, 503]) {
      let cancelled = false;
      const usage = { requestCount: 0, bytesFetched: 0 };
      globalThis.fetch = async () => new Response(new ReadableStream<Uint8Array>({
        pull(controller) { controller.enqueue(new Uint8Array(64_000)); },
        cancel() { cancelled = true; },
      }), { status, headers: { "Content-Type": "text/html", "Content-Length": "9000000" } });
      await assert.rejects(
        runLiveReadinessScan("https://status-fixture.example/", undefined, usage),
        new RegExp("HTTP " + status + ";"),
      );
      assert.equal(cancelled, true, String(status));
      assert.deepEqual(usage, { requestCount: 1, bytesFetched: 0 }, String(status));
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("unusable auxiliary bodies are cancelled while HTTP evidence is retained", async () => {
  const originalFetch = globalThis.fetch;
  const html = '<!doctype html><html lang="en"><head><title>HTTP fixture</title></head><body><h1>Home</h1></body></html>';
  const cancelled: string[] = [];
  const usage = { requestCount: 0, bytesFetched: 0 };
  globalThis.fetch = async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/") return new Response(html, { headers: { "Content-Type": "text/html" } });
    assert.ok(path === "/robots.txt" || path === "/sitemap.xml");
    return new Response(new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array(64_000)); },
      cancel() { cancelled.push(path); },
    }), { status: path === "/robots.txt" ? 403 : 206 });
  };
  try {
    const result = await runLiveReadinessScan("https://status-fixture.example/", undefined, usage);
    assert.deepEqual(cancelled, ["/robots.txt", "/sitemap.xml"]);
    for (const [code, status] of [["robots_policy", 403], ["xml_sitemap", 206]] as const) {
      const finding = result.findings.find((row) => row.code === code);
      assert.equal(finding?.status, "fail");
      assert.equal(finding?.awardedPoints, 0);
      assert.match(finding?.evidence ?? "", new RegExp("HTTP " + status));
    }
    assert.deepEqual(usage, { requestCount: 3, bytesFetched: new TextEncoder().encode(html).byteLength });
    assert.equal(result.bytesFetched, usage.bytesFetched);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("answer readiness recognizes genuine question headings without substring false positives", async () => {
  const originalFetch = globalThis.fetch;
  const cases: Array<{ label: string; body: string; ready: boolean }> = [
    { label: "ordinary business heading", body: "<h2>Business services</h2>", ready: false },
    { label: "ordinary English words with question prefixes", body: "<h3>Island showcase</h3><h4>Warehouse</h4>", ready: false },
    { label: "ordinary Arabic heading with embedded question word", body: "<h2>المعلومات المالية</h2><h3>المكان والخدمات</h3>", ready: false },
    { label: "English question without punctuation", body: "<h2>How does the platform work</h2>", ready: true },
    { label: "English question with inline markup", body: "<h3><span>What</span> does it measure?</h3>", ready: true },
    { label: "Arabic question with inline markup", body: "<h4><strong>كيف</strong> تعمل المنصة؟</h4>", ready: true },
    { label: "Arabic question without punctuation", body: "<h2>متى تظهر النتائج</h2>", ready: true },
    { label: "explicit question with entity punctuation", body: "<h2>Pricing options&#63;</h2>", ready: true },
    { label: "inert question examples", body: "<!-- <h2>What is this?</h2> --><template><h3>How does it work?</h3></template><h2>Business services</h2>", ready: false },
    { label: "question text outside heading", body: "<p>How does it work?</p><h2>Services</h2>", ready: false },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html><head><title>Question heading fixture</title></head><body><h1>Welcome</h1>' + entry.body + "</body></html>";
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        requested.push(path);
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://question-heading.example/");
      const finding = result.findings.find((row) => row.code === "answer_structure");
      assert.equal(finding?.status, entry.ready ? "pass" : "fail", entry.label);
      assert.equal(finding?.awardedPoints, entry.ready ? 8 : 0, entry.label);
      assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("primary heading readiness requires readable H1 text and preserves multiple-heading penalties", async () => {
  const originalFetch = globalThis.fetch;
  const cases = [
    { label: "no heading", body: "<p>Welcome</p>", points: 0 },
    { label: "empty heading", body: "<h1></h1>", points: 0 },
    { label: "whitespace heading", body: "<h1> &nbsp; &#160; </h1>", points: 0 },
    { label: "inert heading content", body: "<h1><!-- Example --><template>Sample</template><script>example()</script></h1>", points: 0 },
    { label: "empty inline formatting", body: "<h1><span> </span></h1>", points: 0 },
    { label: "single meaningful heading", body: "<h1>Website analysis</h1>", points: 6 },
    { label: "Arabic inline heading", body: "<H1 class='hero'><strong>تحليل المواقع</strong></H1>", points: 6 },
    { label: "two empty headings", body: "<h1></h1><h1> </h1>", points: 0 },
    { label: "one meaningful and one empty", body: "<h1>Analysis</h1><h1></h1>", points: 3 },
    { label: "two meaningful headings", body: "<h1>Analysis</h1><h1>Reports</h1>", points: 3 },
    { label: "inert extra heading", body: "<h1>Analysis</h1><template><h1>Example</h1></template>", points: 6 },
  ];
  try {
    for (const entry of cases) {
      const html = "<!doctype html><html><head><title>Heading fixture</title></head><body>" + entry.body + "</body></html>";
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        requested.push(path);
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://primary-heading.example/");
      const finding = result.findings.find((row) => row.code === "primary_heading");
      assert.equal(finding?.awardedPoints, entry.points, entry.label);
      assert.equal(finding?.status, entry.points === 6 ? "pass" : entry.points === 3 ? "partial" : "fail", entry.label);
      assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("identity readiness recognizes Arabic URL segments without accepting off-site or misleading links", async () => {
  const originalFetch = globalThis.fetch;
  const cases = [
    { label: "Arabic company path", body: '<a href="/عن-الشركة">About</a>', ready: true },
    { label: "encoded Arabic contact path", body: '<a href="/ar/' + encodeURIComponent("اتصل-بنا") + '">Contact</a>', ready: true },
    { label: "Arabic path with space", body: '<a href="/من%20نحن/">About</a>', ready: true },
    { label: "Arabic contact underscore", body: '<a href="/تواصل_معنا">Contact</a>', ready: true },
    { label: "same-origin absolute URL", body: '<a href="https://identity-slug.example/عن-الموقع">About</a>', ready: true },
    { label: "English path retained", body: '<a href="/about-us">About</a>', ready: true },
    { label: "external Arabic identity path", body: '<a href="https://other.example/عن-الشركة">About</a>', ready: false },
    { label: "credential-bearing URL", body: '<a href="https://user@identity-slug.example/اتصل-بنا">Contact</a>', ready: false },
    { label: "query-only hint", body: '<a href="/search?q=عن-الشركة">Search</a>', ready: false },
    { label: "fragment-only hint", body: '<a href="/#اتصل-بنا">Contact</a>', ready: false },
    { label: "encoded slash", body: '<a href="/news%2Fعن-الشركة">News</a>', ready: false },
    { label: "malformed percent encoding", body: '<a href="/%FFعن-الشركة">About</a>', ready: false },
    { label: "unrelated Arabic slug", body: '<a href="/خبر-عن-الشركة">News</a>', ready: false },
    { label: "inert Arabic link", body: '<template><a href="/عن-الشركة">About</a></template>', ready: false },
  ];
  try {
    for (const entry of cases) {
      const html = "<!doctype html><html><head><title>Identity fixture</title></head><body>" + entry.body + "</body></html>";
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        requested.push(path);
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://identity-slug.example/");
      const finding = result.findings.find((row) => row.code === "identity_paths");
      assert.equal(finding?.status, entry.ready ? "pass" : "fail", entry.label);
      assert.equal(finding?.awardedPoints, entry.ready ? 6 : 0, entry.label);
      assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("malformed body anchors cannot earn identity points or enter the page audit queue", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://anchor-hints.example";
  const cases = [
    { href: "/\\about", path: null },
    { href: "https:/anchor-hints.example/about", path: null },
    { href: "https:///anchor-hints.example/about", path: null },
    { href: "///anchor-hints.example/about", path: null },
    { href: "/ab&#9;out", path: null },
    { href: "/about us", path: null },
    { href: "/about-us", path: "/about-us" },
    { href: "https://anchor-hints.example/contact", path: "/contact" },
    { href: "//anchor-hints.example/company", path: "/company" },
    { href: "/about%20us", path: "/about%20us", identity: false },
    { href: " /عن-الشركة ", path: "/" + encodeURIComponent("عن-الشركة") },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html><head><title>Anchor fixture</title></head><body><h1>Welcome</h1><a href="' + entry.href + '">About</a></body></html>';
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        requested.push(path);
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      };
      const result = await runLiveReadinessScan(origin + "/");
      const identity = Boolean(entry.path) && entry.identity !== false;
      const finding = result.findings.find((row) => row.code === "identity_paths");
      assert.equal(finding?.status, identity ? "pass" : "fail", entry.href);
      assert.equal(finding?.awardedPoints, identity ? 6 : 0, entry.href);
      assert.deepEqual(result.internalLinks, entry.path ? [origin + entry.path] : [], entry.href);
      assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.href);
      assert.equal(result.requestCount, 3, entry.href);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("body anchor evidence and audit candidates respect the active document base", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://anchor-base.example";
  const cases = [
    { label: "external base with relative link", head: '<base href="https://other.example/">', href: "about", path: "" },
    { label: "external base with root-relative link", head: '<base href="//other.example/">', href: "/contact", path: "" },
    { label: "local base changes directory", head: '<base href="/docs/">', href: "about", path: "/docs/about" },
    { label: "local base with Arabic contact slug", head: '<base href="/ar/">', href: "اتصل-بنا", path: "/ar/" + encodeURIComponent("اتصل-بنا") },
    { label: "absolute same-origin link ignores external base", head: '<base href="https://other.example/">', href: origin + "/about", path: "/about" },
    { label: "protocol-relative link uses base scheme", head: '<base href="http://other.example/">', href: "//anchor-base.example/about", path: "" },
    { label: "first base with href wins", head: '<base target="_blank"><base href="/docs/"><base href="https://other.example/">', href: "contact", path: "/docs/contact" },
    { label: "empty base still wins", head: '<base href=""><base href="https://other.example/">', href: "about", path: "/about" },
    { label: "inert base ignored", head: '<template><base href="https://other.example/"></template><!-- <base href="https://other.example/"> -->', href: "about", path: "/about" },
    { label: "malformed base fails closed", head: '<base href="https:///other.example/">', href: "/about", path: "" },
    { label: "unsafe base fails closed", head: '<base href="javascript:alert(1)">', href: "/about", path: "" },
    { label: "absolute link survives unusable base", head: '<base href="javascript:alert(1)">', href: origin + "/contact", path: "/contact" },
    { label: "credentials in base cannot establish identity", head: '<base href="https://user@anchor-base.example/">', href: "about", path: "" },
    { label: "fragment is not an independent audit candidate", head: '<base href="/about">', href: "#team", path: "" },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html><head><title>Anchor base fixture</title>' + entry.head +
        '</head><body><h1>Welcome</h1><a href="' + entry.href + '">About</a></body></html>';
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        assert.equal(url.origin, origin, entry.label);
        requested.push(url.pathname);
        if (url.pathname === "/robots.txt") return new Response("User-agent: *\\nAllow: /");
        if (url.pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response(html, { headers: { "Content-Type": "text/html" } });
      };
      const result = await runLiveReadinessScan(origin + "/");
      const finding = result.findings.find((row) => row.code === "identity_paths");
      assert.equal(finding?.status, entry.path ? "pass" : "fail", entry.label);
      assert.equal(finding?.awardedPoints, entry.path ? 6 : 0, entry.label);
      assert.deepEqual(result.internalLinks, entry.path ? [origin + entry.path] : [], entry.label);
      assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("discarded crawler responses cannot stall the scan while cancellation is pending", async () => {
  const originalFetch = globalThis.fetch;
  try {
    for (const [status, headers, chunkSize, error] of [
      [302, {}, 1, /incomplete redirect/],
      [503, {}, 1, /HTTP 503/],
      [200, { "Content-Length": "1500001" }, 1, /larger than the scan safety limit/],
      [200, {}, 1500001, /larger than the scan safety limit/],
    ] as const) {
      let releaseCancellation: () => void = () => {};
      const cleanup = new Promise<void>((resolve) => { releaseCancellation = resolve; });
      let cancellationStarted = false;
      let calls = 0;
      globalThis.fetch = async () => {
        calls++;
        return new Response(new ReadableStream<Uint8Array>({
          pull(controller) { controller.enqueue(new Uint8Array(chunkSize)); },
          cancel() { cancellationStarted = true; return cleanup; },
        }), { status, headers });
      };
      const scan = runLiveReadinessScan("https://stalled-cleanup.example/");
      let timeout: ReturnType<typeof setTimeout> | undefined;
      try {
        await assert.rejects(Promise.race([
          scan,
          new Promise<never>((_, reject) => {
            timeout = setTimeout(() => reject(new Error("Scan waited for cancellation cleanup")), 1_000);
          }),
        ]), error);
        assert.equal(cancellationStarted, true, String(status));
        assert.equal(calls, 1, "rejected homepage must not crawl auxiliaries");
      } finally {
        clearTimeout(timeout);
        releaseCancellation();
        await scan.catch(() => undefined);
      }
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("malformed website selectors fail before URL parser repair or network access", async () => {
  const malformed = [
    "\thttps://public.example/report",
    "https://public.example/report\n",
    "\r\npublic.example/report",
    "https://public.example/report\t ",
    " \vhttps://public.example/report",
    "https://public.example/report\f",
    "https://public.example/re\tport",
    "https:///public.example/report",
    "https://@public.example/report",
    "https://:@public.example/report",
    "@public.example/report",
    ":@public.example/report",
    "https:////public.example/report",
    "//public.example/report",
    "https://public.example\\report",
    "public.example\\report",
    "https://public.example/report\u0000",
    "https://public.example/report\u007f",
  ];
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls++;
    throw new Error("Unexpected network request");
  };
  try {
    for (const url of malformed) {
      assert.equal(safeSourceUrl(url), null, JSON.stringify(url));
      assert.throws(() => parseTargetInput({ url }), /invalid_input|valid public website address/);
      await assert.rejects(runLiveReadinessScan(url), /valid public website address/);
    }
    assert.equal(calls, 0);
    for (const [value, expected] of [
      ["public.example/report", "https://public.example/report"],
      ["HTTPS://PUBLIC.example/Case", "https://public.example/Case"],
      [" https://public.example/a%5Cb ", "https://public.example/a%5Cb"],
      ["https://public.example/a%00b", "https://public.example/a%00b"],
      ["https://public.example/@report?user=@", "https://public.example/@report?user=@"],
    ]) {
      assert.equal(safeSourceUrl(value), expected);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
