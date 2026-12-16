import assert from "node:assert/strict";
import test from "node:test";
import { aggregateActualVisibility, aggregatePlannedVisibility, hasCompleteMeasurementCoverage, analyzeVisibilityResponse, businessContextForVisibility, discoverWebsiteContext, discoverWebsiteIdentityCandidates, generateIntentPrompts, isTechnicalWebsiteVocabulary, runActualVisibility, type DiscoveredSiteContext, type IntentPrompt, type VisibilityEngineRun } from "../lib/ai-visibility";
import { generateTargetPrompts, parseTargetDiscovery, type AnalysisTarget, type TargetInput } from "../lib/analysis-target";
import { runLiveReadinessScan } from "../lib/live-readiness";
import { decodeHtmlEntities, sanitizeProviderAnswer } from "../lib/answer-text";
import type { EngineAdapter, EngineResponse } from "../lib/ai-engines/engine-adapter";
import { OpenRouterEngineAdapter } from "../lib/ai-engines/openrouter-engine-adapter";
import { actualProviderCostMicros } from "../lib/ai-engines/pricing";
import { buildAnalysisInsights } from "../lib/analysis-insights";
import { analysisPolicy } from "../lib/analysis-policy";

const OPENROUTER_TEST_MODEL = "openai/test-model";

const context: DiscoveredSiteContext = {
  brand: { value: "Northstar", confidence: 94, evidence: ["Organization structured data"] },
  description: { value: "Analytics for retailers", confidence: 86, evidence: ["Meta description"] },
  category: { value: "Retail analytics", confidence: 82, evidence: ["Structured data type/category"] },
  offerings: { value: ["Demand forecasting"], confidence: 86, evidence: ["Product structured data"] },
  languages: { value: ["en"], confidence: 92, evidence: ["HTML lang"] },
  markets: { value: ["United Kingdom"], confidence: 86, evidence: ["Structured geographic data"] },
  intents: { value: ["discovery", "comparison", "recommendation", "alternatives"], confidence: 75, evidence: ["Framework"] },
  competitors: { value: ["RivalCo"], confidence: 66, evidence: ["Comparison language"] },
  sourceUrl: "https://northstar.example/",
};

test("discovers entity, offerings, language, market, and explicit competitors from one URL crawl", () => {
  const discovered = discoverWebsiteContext({
    sourceUrl: "https://northstar.co.uk/",
    finalUrl: "https://northstar.co.uk/",
    title: "Northstar | Retail Intelligence",
    description: "Demand forecasting for modern retailers.",
    htmlLang: "en-GB",
    html: `<html lang="en-GB"><head><meta property="og:site_name" content="Northstar"><script type="application/ld+json">{"@type":"Organization","name":"Northstar","areaServed":"United Kingdom","makesOffer":{"@type":"Service","name":"Demand forecasting"}}</script></head><body><a href="/services/forecasting">Demand forecasting</a><p>Compare Northstar with RivalCo.</p></body></html>`,
    visibleText: "Compare Northstar with RivalCo. Demand forecasting for retailers.",
  });
  assert.equal(discovered.brand.value, "Northstar");
  assert.ok(discovered.offerings.value.includes("Demand forecasting"));
  assert.ok(discovered.languages.value.includes("en"));
  assert.ok(discovered.markets.value.includes("United Kingdom"));
  assert.ok(discovered.competitors.value.includes("RivalCo"));
  assert.ok(discovered.brand.confidence > 90);
});

test("URL identity stays anchored to the submitted domain and similar external names are not proof", () => {
  const html = `<html><head><title>AI Arabic &#8211; Artificial intelligence news</title></head><body>
    <script type="application/ld+json">{"@type":"Organization","name":"Belarabi","url":"https://belarabi.me"}</script>
    <script type="application/ld+json">{"@type":"Organization","name":"AI Arabic Telegram","url":"https://t.me/aiarabic"}</script>
  </body></html>`;
  const identities = discoverWebsiteIdentityCandidates({
    html,
    title: "AI Arabic &#8211; Artificial intelligence news",
    finalUrl: "https://aiarabic.com/",
  });
  assert.deepEqual(identities.map((item) => item.name), ["AI Arabic"]);
  const discovered = discoverWebsiteContext({
    sourceUrl: "https://aiarabic.com/",
    finalUrl: "https://aiarabic.com/",
    title: "AI Arabic &#8211; Artificial intelligence news",
    description: "Arabic artificial intelligence news",
    htmlLang: "en",
    html,
    visibleText: "Arabic artificial intelligence news",
  });
  assert.equal(discovered.brand.value, "AI Arabic");
  assert.equal(discovered.category.value, "Artificial intelligence news");
});

test("website identity rejects empty, non-web and credential-bearing references", () => {
  for (const url of [
    "",
    "  ",
    "ftp://same.example/about",
    "https://user@same.example/about",
    "https://user:pass@same.example/about",
  ]) {
    const organization = {
      "@type": "Organization",
      name: "Unrelated Brand",
      url,
      sameAs: ["https://external.example/about"],
    };
    assert.deepEqual(
      discoverWebsiteIdentityCandidates({
        html: `<script type="application/ld+json">${JSON.stringify(organization)}</script>`,
        title: "Actual Brand",
        finalUrl: "https://same.example/",
      }).map((candidate) => candidate.name),
      ["Actual Brand"],
      JSON.stringify(url),
    );
  }
});

test("structured identity and market evidence reject raw control URL references", () => {
  const malformed = [
    "https://fixtu\tre.example/",
    "https://fixture.example/\nabout",
    "\rhttps://fixture.example/",
    "/about\u0000",
    "/about\u007f",
    "/about\u0085",
    "\ufeffhttps://fixture.example/",
  ];
  for (const reference of malformed) {
    for (const field of ["url", "@id", "sameAs"]) {
      const organization = {
        "@type": "Organization",
        name: "Other Company",
        [field]: reference,
        areaServed: "France",
      };
      const input = {
        sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/",
        title: "Actual Brand", description: "", htmlLang: "en", visibleText: "",
        html: '<script type="application/ld+json">' + JSON.stringify(organization) + '</script>',
      };
      const label = field + ": " + JSON.stringify(reference);
      assert.deepEqual(discoverWebsiteIdentityCandidates(input).map((item) => item.name), ["Actual Brand"], label);
      // sameAs alone is not a business-context URL; retain existing social-link semantics.
      if (field !== "sameAs")
        assert.deepEqual(discoverWebsiteContext(input).markets.value, ["Global"], label);
    }
  }
  for (const reference of ["/عن-الشركة", "#organization", "/about%09team", "https://www.fixture.example/"]) {
    const organization = {
      "@type": "Organization", name: "Actual Brand", url: reference,
      sameAs: "https://fixtu\tre.example/", areaServed: "Saudi Arabia",
    };
    const input = {
      sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/",
      title: "Actual Brand", description: "", htmlLang: "en", visibleText: "",
      html: '<script type="application/ld+json">' + JSON.stringify(organization) + '</script>',
    };
    assert.ok(discoverWebsiteIdentityCandidates(input)[0].evidence.some((value) => value.includes("anchored to")), reference);
    assert.deepEqual(discoverWebsiteContext(input).markets.value, ["Saudi Arabia", "Global"], reference);
  }
});

test("website identity retains legitimate relative and same-host web references", () => {
  for (const url of [
    "/about",
    "#organization",
    "https://same.example/about",
    "http://www.same.example/about",
  ]) {
    const organization = {
      "@type": "Organization",
      name: "Actual Brand",
      url,
      sameAs: ["https://external.example/about"],
    };
    const candidates = discoverWebsiteIdentityCandidates({
      html: `<script type="application/ld+json">${JSON.stringify(organization)}</script>`,
      title: "Actual Brand",
      finalUrl: "https://same.example/",
    });
    assert.equal(candidates.length, 1, url);
    assert.equal(candidates[0].name, "Actual Brand", url);
    assert.ok(candidates[0].evidence.some((value) => value.includes("anchored to")), url);
  }
});

test("website identity merges invisible-format variants without rewriting display names", () => {
  for (const format of ["\u200b", "\u200c", "\u200d", "\u2060", "\ufeff", "&#8203;"]) {
    const name = "North" + format + "star";
    const candidates = discoverWebsiteIdentityCandidates({
      html: '<script type="application/ld+json">' + JSON.stringify({
        "@type": "Organization",
        name,
        url: "/about",
      }) + "</script>",
      title: "Northstar",
      finalUrl: "https://northstar.example/",
    });
    assert.equal(candidates.length, 1, JSON.stringify(format));
    assert.equal(candidates[0].name, decodeHtmlEntities(name));
    assert.ok(candidates[0].evidence.some((value) => value.includes("anchored to")));
    assert.ok(candidates[0].evidence.includes("Page title on submitted domain"));
  }
  const name = "توسعه نرم\u200cافزار";
  const candidates = discoverWebsiteIdentityCandidates({
    html: '<script type="application/ld+json">' + JSON.stringify({
      "@type": "Organization",
      name,
      url: "/about",
    }) + "</script>",
    title: "توسعه نرم‌افزار",
    finalUrl: "https://same.example/",
  });
  assert.deepEqual(candidates.map((candidate) => candidate.name), [name]);
});

test("conflicting identities anchored on the submitted website remain ambiguous", () => {
  const html = `<html><head><meta property="og:site_name" content="Second Identity"></head><body>
    <script type="application/ld+json">{"@type":"Organization","name":"First Identity","url":"https://same.example/about"}</script>
  </body></html>`;
  assert.deepEqual(
    discoverWebsiteIdentityCandidates({
      html,
      title: "Ignored title",
      finalUrl: "https://same.example/",
    }).map((item) => item.name),
    ["First Identity", "Second Identity"],
  );
});


test("business phrases preserve words sharing a brand prefix and remove only standalone brand prefixes", () => {
  for (const [brand, heading, expected] of [
    ["AI", "Air conditioning maintenance", "Air conditioning maintenance"],
    ["نور", "نورانية للتصميم الداخلي", "نورانية للتصميم الداخلي"],
    ["Northstar", "Northstar: Retail analytics", "Retail analytics"],
    ["Northstar", "Northstar Retail analytics", "Retail analytics"],
    ["A+B", "A+B — Retail analytics", "Retail analytics"],
  ]) {
    const result = discoverWebsiteContext({
      sourceUrl: "https://example.com/",
      finalUrl: "https://example.com/",
      title: brand,
      description: "",
      htmlLang: "en",
      html: `<h1>${heading}</h1>`,
      visibleText: heading,
    });
    assert.equal(result.category.value, expected, heading);
    assert.equal(result.category.evidence[0], "Homepage H1", heading);
  }
});

test("visible business content outranks SearchAction and other structured-data vocabulary", () => {
  const html = `<html lang="en"><head>
    <title>Northstar | Retail analytics for modern stores</title>
    <meta name="description" content="Northstar provides retail analytics and inventory planning services.">
    <script type="application/ld+json">{
      "@context":"https://schema.org",
      "@type":"WebSite",
      "name":"Northstar",
      "url":"https://northstar.example/",
      "potentialAction":{"@type":"SearchAction","target":"https://northstar.example/?s={search_term_string}","query-input":"required name=search_term_string"},
      "publisher":{"@type":"Organization","name":"Organization","description":"Northstar provides retail analytics and inventory planning services."},
      "mainEntity":{"@type":"WebPage","category":"potentialAction"},
      "hasOfferCatalog":{"@type":"ItemList","itemListElement":[
        {"@type":"Product","name":"Organization"},
        {"@type":"Service","name":"Demand forecasting"}
      ]}
    }</script>
  </head><body>
    <h1>Retail analytics for modern stores</h1>
    <p>We provide retail analytics and demand forecasting for modern retailers.</p>
    <nav><a href="/services/inventory-planning">Inventory planning</a></nav>
    <section class="product-cards"><article><h2>Demand forecasting</h2></article></section>
  </body></html>`;
  const visibleText = "Northstar Retail analytics for modern stores We provide retail analytics and demand forecasting for modern retailers. Inventory planning Demand forecasting";
  const discovered = discoverWebsiteContext({
    sourceUrl: "https://northstar.example/",
    finalUrl: "https://northstar.example/",
    title: "Northstar | Retail analytics for modern stores",
    description: "Northstar provides retail analytics and inventory planning services.",
    htmlLang: "en",
    html,
    visibleText,
  });
  assert.equal(
    discovered.category.value,
    "retail analytics and demand forecasting for modern retailers",
  );
  assert.equal(discovered.category.evidence[0], "Visible homepage business copy");
  assert.ok(discovered.category.confidence >= 80);
  assert.ok(discovered.offerings.value.includes("Inventory planning"));
  assert.ok(discovered.offerings.value.includes("Demand forecasting"));
  for (const forbidden of [
    "SearchAction",
    "SearchAction services",
    "WebSite",
    "WebPage",
    "Organization",
    "potentialAction",
    "publisher",
    "mainEntity",
  ]) {
    assert.notEqual(discovered.category.value, forbidden);
    assert.ok(!discovered.offerings.value.includes(forbidden));
  }
  const selected = businessContextForVisibility(discovered);
  assert.ok(selected);
  const target: AnalysisTarget = {
    kind: "website",
    input: "https://northstar.example/",
    name: "Northstar",
    websiteUrl: "https://northstar.example/",
    aliases: [],
    category: selected,
    language: "en",
    country: "Global",
    identityConfirmed: false,
  };
  const prompts = generateTargetPrompts(target);
  assert.equal(prompts.length, 3);
  assert.ok(prompts.slice(1).every((prompt) => prompt.question.includes(selected)));
  assert.ok(prompts.every((prompt) => !prompt.question.includes("SearchAction")));
});

test("technical or low-confidence context cannot create unbranded prompts", () => {
  for (const value of [
    "SearchAction",
    "WebSite",
    "Organization",
    "potentialAction",
    "mainEntityOfPage",
    "SoftwareApplication",
    "MedicalOrganization",
    "og:title",
    "meta tag",
    "JSON-LD",
    "<h1>",
  ])
    assert.equal(isTechnicalWebsiteVocabulary(value), true, value);

  const html = `<html><head><title>Example</title><script type="application/ld+json">{"@type":"WebSite","potentialAction":{"@type":"SearchAction"}}</script></head><body><h1>Welcome</h1></body></html>`;
  const discovered = discoverWebsiteContext({
    sourceUrl: "https://example.test/",
    finalUrl: "https://example.test/",
    title: "Example",
    description: "",
    htmlLang: "en",
    html,
    visibleText: "Example Welcome",
  });
  assert.equal(discovered.category.value, "");
  assert.equal(discovered.category.confidence, 0);
  assert.deepEqual(discovered.offerings.value, []);
  assert.equal(businessContextForVisibility(discovered), "");
  assert.equal(
    generateTargetPrompts({
      kind: "website",
      input: "https://example.test/",
      name: "Example",
      websiteUrl: "https://example.test/",
      aliases: [],
      category: "SearchAction",
      language: "en",
      country: "Global",
      identityConfirmed: false,
    }).length,
    1,
  );
});

test("Arabic production regression shape derives AI-news context from visible copy, not SearchAction", () => {
  const visibleBusinessCopy = "أخبار وتحليلات الذكاء الاصطناعي باللغة العربية";
  const html = `<html dir="rtl" lang="ar"><head>
    <title>AI بالعربي | إيه آي بالعربي &#8211; أخبار الذكاء الاصطناعي باللغة العربية</title>
    <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"AI بالعربي","url":"https://aiarabic.com/","potentialAction":{"@type":"SearchAction","target":"https://aiarabic.com/?s={search_term_string}"}}</script>
  </head><body><h1>أخبار الذكاء الاصطناعي باللغة العربية</h1><p>نقدم ${visibleBusinessCopy}.</p></body></html>`;
  const discovered = discoverWebsiteContext({
    sourceUrl: "https://aiarabic.com/",
    finalUrl: "https://aiarabic.com/",
    title: "AI بالعربي | إيه آي بالعربي – أخبار الذكاء الاصطناعي باللغة العربية",
    description: "",
    htmlLang: "ar",
    html,
    visibleText: `AI بالعربي أخبار الذكاء الاصطناعي باللغة العربية نقدم ${visibleBusinessCopy}`,
  });
  assert.equal(discovered.category.value, visibleBusinessCopy);
  assert.ok(!businessContextForVisibility(discovered).includes("SearchAction"));
  assert.ok(
    generateTargetPrompts({
      kind: "website",
      input: "https://aiarabic.com/",
      name: discovered.brand.value,
      websiteUrl: "https://aiarabic.com/",
      aliases: ["إيه آي بالعربي"],
      category: businessContextForVisibility(discovered),
      language: "ar",
      country: "Global",
      identityConfirmed: false,
    })
      .slice(1)
      .every((prompt) => !prompt.question.includes("SearchAction")),
  );
});

test("generates contextual intent prompts without forcing the tested brand into the answer", () => {
  const prompts = generateIntentPrompts(context);
  assert.deepEqual(prompts.map(item => item.intent), ["discovery", "comparison", "recommendation", "alternatives"]);
  assert.ok(prompts.every(item => item.question.includes("Demand forecasting")));
  assert.ok(prompts.every(item => !item.question.includes("Northstar")));
});

test("extracts brand visibility, recommendation, list position, competitors, and citations", () => {
  const analysis = analyzeVisibilityResponse({
    responseText: "1. Northstar — a top recommended option.\n2. RivalCo — an alternative.",
    brand: "Northstar",
    sourceUrl: context.sourceUrl,
    knownCompetitors: ["RivalCo"],
    citations: [{ url: "https://source.example/a", title: "Market guide", startIndex: 0, endIndex: 10 }],
  });
  assert.equal(analysis.brandVisible, true);
  assert.equal(analysis.mentionCount, 1);
  assert.equal(analysis.recommendationStatus, "recommended");
  assert.equal(analysis.recommendationPosition, 1);
  assert.ok(analysis.competitorsMentioned.includes("RivalCo"));
  assert.ok(analysis.evidence.some(item => item.type === "citation" && item.sourceUrl === "https://source.example/a"));
});

test("counts distinct mention spans across overlapping and case-variant aliases", () => {
  for (const [brand, aliases, responseText, count] of [
    ["Northstar", ["northstar", "NORTHSTAR"], "Northstar", 1],
    ["Northstar", ["Northstar Analytics"], "Northstar Analytics; Northstar.", 2],
    ["Northstar Analytics", ["Northstar"], "Northstar Analytics", 1],
    ["Northstar", ["NS"], "NS,Northstar;NS", 3],
    ["Northstar", ["Northstar Analytics"], "NorthstarPlus and Northstar AnalyticsPlus", 1],
    ["أفق", ["أفق الرقمية"], "أفق الرقمية، أفق", 2],
    ["Northstar", ["A+B"], "A+B and AAB", 1],
    ["Northstar", ["", " "], "Unrelated response.", 0],
  ] as const) {
    const analysis = analyzeVisibilityResponse({
      brand, aliases: [...aliases], responseText, sourceUrl: "",
      knownCompetitors: [], citations: [],
    });
    assert.equal(analysis.mentionCount, count, responseText);
    assert.equal(analysis.brandVisible, count > 0, responseText);
    const mention = analysis.evidence.find((item) => item.type === "brand_mention");
    assert.equal(mention?.metadata.mentionCount ?? 0, count, responseText);
  }
});

test("visibility evidence and recommendation use a complete brand or alias mention", () => {
  const gap = "Unrelated filler. ".repeat(25);
  for (const [brand, aliases, responseText, expected] of [
    ["Northstar", [], "NorthstarPlus is the best. " + gap + "Northstar is available.", "Northstar is available."],
    ["Northstar", ["NS Analytics"], "NorthstarPlus is the best. " + gap + "NS Analytics is available.", "NS Analytics is available."],
    ["أفق", [], "أفقية هي أفضل خدمة. " + gap + "أفق متاحة.", "أفق متاحة."],
    ["Northstar", [], "NorthstarPlus is not suitable. " + gap + "Northstar is recommended.", "Northstar is recommended."],
  ] as const) {
    const analysis = analyzeVisibilityResponse({
      brand, aliases: [...aliases], responseText, sourceUrl: "",
      knownCompetitors: [], citations: [],
    });
    assert.equal(analysis.mentionCount, 1, responseText);
    assert.equal(analysis.recommendationStatus, expected.endsWith("recommended.") ? "recommended" : "mentioned");
    const evidence = analysis.evidence.find(item => item.type === "brand_mention");
    assert.ok(evidence?.excerpt.includes(expected), evidence?.excerpt);
    assert.ok(!evidence?.excerpt.includes("NorthstarPlus"));
    assert.ok(!evidence?.excerpt.includes("أفقية"));
  }
});

test("competitor evidence skips earlier partial-name matches", () => {
  const analysis = analyzeVisibilityResponse({
    brand: "Northstar",
    responseText: "RivalCoPlus is unrelated. " + "Filler. ".repeat(50) + "RivalCo is available.",
    sourceUrl: "", knownCompetitors: ["RivalCo"], citations: [],
  });
  const evidence = analysis.evidence.find(item => item.type === "competitor_mention" && item.entityName === "RivalCo");
  assert.ok(evidence?.excerpt.includes("RivalCo is available."), evidence?.excerpt);
  assert.ok(!evidence?.excerpt.includes("RivalCoPlus"));
});

test("numbered positions require the named entry rather than a substring or description", () => {
  for (const [brand, aliases, text, visible, position] of [
    ["Northstar", [], "1. NorthstarPlus — analytics", false, null],
    ["Northstar", [], "1. RivalCo — compared with Northstar", true, null],
    ["Northstar", [], "1. RivalCo — compared with Northstar\n2. Northstar — analytics", true, 2],
    ["Northstar", [], "0. Northstar — invalid rank", true, null],
    ["Northstar", [], "3. **Northstar** — analytics", true, 3],
    ["Northstar", ["NS Analytics"], "4) [NS Analytics](https://example.test/) — tools", true, 4],
    ["أفق", [], "1. آفاق — البديل\n2. مقارنة مع أفق", true, null],
    ["أفق", [], "2. **أفق** — التحليلات", true, 2],
  ] as const) {
    const analysis = analyzeVisibilityResponse({
      brand, aliases: [...aliases], responseText: text, sourceUrl: "",
      knownCompetitors: [], citations: [],
    });
    assert.equal(analysis.brandVisible, visible, text);
    assert.equal(analysis.recommendationPosition, position, text);
    assert.equal(analysis.evidence.some((item) => item.type === "list_position"), position !== null, text);
    if (position === null) assert.notEqual(analysis.recommendationStatus, "listed", text);
  }
});

test("ranked evidence quotes the actual numbered entry rather than an earlier mention", () => {
  const filler = "Unrelated filler. ".repeat(40);
  for (const [brand, alias, rival, rankedBrand, rankedRival] of [
    ["Northstar", "NS Analytics", "RivalCo", "2. **NS Analytics** — tools", "3. RivalCo — alternative"],
    ["أفق", "أفق الرقمية", "مدار", "2. **أفق الرقمية** — التحليلات", "3. مدار — البديل"],
  ] as const) {
    const analysis = analyzeVisibilityResponse({
      brand, aliases: [alias], sourceUrl: "", knownCompetitors: [rival], citations: [],
      responseText: brand + " and " + rival + " are mentioned. " + filler + "\n" + rankedBrand + "\n" + rankedRival,
    });
    assert.equal(analysis.recommendationPosition, 2);
    const mention = analysis.evidence.find(item => item.type === "brand_mention");
    assert.ok(mention?.excerpt.includes("are mentioned."));
    const rank = analysis.evidence.find(item => item.type === "list_position");
    assert.equal(rank?.position, 2);
    assert.equal(rank?.excerpt, rankedBrand);
    const competitor = analysis.evidence.find(item => item.type === "competitor_mention" && item.entityName === rival);
    assert.equal(competitor?.position, 3);
    assert.equal(competitor?.excerpt, rankedRival);
  }
});

test("localized decimal digits preserve ranked evidence and discover listed competitors", () => {
  for (const [brandLine, competitorLine, position, competitorPosition] of [
    ["٢. **أفق** — التحليلات", "٣. مدار — البديل", 2, 3],
    ["۱۲) أفق — التحليلات", "۱۳. مدار — البديل", 12, 13],
    ["2. أفق — التحليلات", "3. مدار — البديل", 2, 3],
  ] as const) {
    const analysis = analyzeVisibilityResponse({
      brand: "أفق", sourceUrl: "", knownCompetitors: [], citations: [],
      responseText: brandLine + "\n" + competitorLine,
    });
    assert.equal(analysis.recommendationPosition, position);
    assert.equal(analysis.evidence.find(item => item.type === "list_position")?.excerpt, brandLine);
    const rival = analysis.evidence.find(item => item.type === "competitor_mention" && item.entityName === "مدار");
    assert.equal(rival?.position, competitorPosition);
    assert.equal(rival?.excerpt, competitorLine);
  }
  for (const responseText of [
    "٠. أفق — invalid rank", "۰۰. أفق — invalid rank", "١٠٠. أفق — over limit",
    "٢. أفقية — different name", "۳. مدار — compared with أفق",
  ]) {
    const analysis = analyzeVisibilityResponse({
      brand: "أفق", sourceUrl: "", knownCompetitors: [], citations: [], responseText,
    });
    assert.equal(analysis.recommendationPosition, null, responseText);
    assert.ok(!analysis.evidence.some(item => item.type === "list_position"), responseText);
  }
});

test("discovery rejects zero and unseparated numbered competitor labels", () => {
  for (const responseText of [
    "0. Phantom — tools", "٠. وهم — أدوات", "۰۰) وهم — أدوات",
    "2.Phantom — tools", "٢.وهم — أدوات", "۲)وهم — أدوات",
  ]) {
    const analysis = analyzeVisibilityResponse({
      brand: "Northstar", sourceUrl: "", knownCompetitors: [], citations: [], responseText,
    });
    assert.deepEqual(analysis.competitorsMentioned, [], responseText);
    assert.ok(!analysis.evidence.some(item => item.type === "competitor_mention"), responseText);
  }
  for (const [responseText, name, rank] of [
    ["2. RivalCo — tools", "RivalCo", 2],
    ["٢) مدار — أدوات", "مدار", 2],
    ["۱۲. مدار — أدوات", "مدار", 12],
    ["- RivalCo — tools", "RivalCo", null],
  ] as const) {
    const analysis = analyzeVisibilityResponse({
      brand: "Northstar", sourceUrl: "", knownCompetitors: [], citations: [], responseText,
    });
    assert.deepEqual(analysis.competitorsMentioned, [name], responseText);
    assert.equal(analysis.evidence.find(item => item.type === "competitor_mention")?.position, rank, responseText);
  }
  const known = analyzeVisibilityResponse({
    brand: "Northstar", sourceUrl: "", knownCompetitors: ["RivalCo"], citations: [],
    responseText: "0. RivalCo — tools",
  });
  assert.deepEqual(known.competitorsMentioned, ["RivalCo"]);
  assert.equal(known.evidence.find(item => item.type === "competitor_mention")?.position, null);
});


test("inferred competitor labels preserve hyphenated names rather than phantom prefixes", () => {
  for (const [responseText, name, rank] of [
    ["2. Alpha-Beta — tools", "Alpha-Beta", 2],
    ["2. **Alpha-Beta** - tools", "Alpha-Beta", 2],
    ["٣. مدار-الشرق: أدوات", "مدار-الشرق", 3],
    ["- Delta-West", "Delta-West", null],
    ["4. RivalCo - tools", "RivalCo", 4],
    ["5. Alpha-Beta– tools", "Alpha-Beta", 5],
    ["6. Alpha-Beta", "Alpha-Beta", 6],
    ["7. RivalCo: tools", "RivalCo", 7],
  ] as const) {
    const analysis = analyzeVisibilityResponse({
      brand: "Northstar", sourceUrl: "", knownCompetitors: [], citations: [], responseText,
    });
    assert.deepEqual(analysis.competitorsMentioned, [name], responseText);
    const evidence = analysis.evidence.find(item => item.type === "competitor_mention");
    assert.equal(evidence?.entityName, name, responseText);
    assert.equal(evidence?.position, rank, responseText);
  }
  const own = analyzeVisibilityResponse({
    brand: "North-Star", sourceUrl: "", knownCompetitors: [], citations: [],
    responseText: "1. North-Star — tools",
  });
  assert.deepEqual(own.competitorsMentioned, []);
  assert.equal(own.recommendationPosition, 1);
});

test("competitor evidence does not attribute another entity's numbered entry to a comparison", () => {
  const analysis = analyzeVisibilityResponse({
    brand: "Northstar", responseText: "1. Northstar — comparable with RivalCo\n2. RivalCoPlus — analytics",
    sourceUrl: "", knownCompetitors: ["RivalCo"], citations: [],
  });
  assert.equal(analysis.recommendationPosition, 1);
  const rival = analysis.evidence.find((item) => item.type === "competitor_mention" && item.entityName === "RivalCo");
  assert.ok(rival);
  assert.equal(rival.position, null);
});

test("keeps Actual AI Visibility scoring independent from readiness", () => {
  const readinessScore = 91;
  const run = {
    error: null,
    responseText: "No tested brand appears.", surfaceType: "api_with_search", intent: "recommendation",
    analysis: { brandVisible: false, recommendationStatus: "absent", recommendationPosition: null },
  } as VisibilityEngineRun;
  const visibility = aggregateActualVisibility([run], 1);
  assert.equal(visibility.score, 0);
  assert.equal(readinessScore, 91);
});

test("runs through the EngineAdapter contract and preserves provider failure as a partial result", async () => {
  let calls = 0;
  const adapter: EngineAdapter = {
    provider: "Test API",
    model: "test-model",
    async run(request): Promise<EngineResponse> {
      calls += 1;
      return calls === 2 ? {
        provider: "Test API", model: "test-model", surfaceType: "api_with_search", responseText: null,
        sources: [], citations: [], usage: { inputTokens: null, cachedInputTokens: null, outputTokens: null, totalTokens: null },
        estimatedCostMicros: null, durationMs: 2, retryCount: 2, providerRunId: null, timestamp: new Date().toISOString(),
        error: { code: "rate_limit", message: "Rate limited", status: 429, retryable: true },
      } : {
        provider: "Test API", model: "test-model", surfaceType: request.useSearch ? "api_with_search" : "api_without_search",
        responseText: "Northstar is a recommended option.", sources: [], citations: [],
        usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 8, totalTokens: 18 }, estimatedCostMicros: null,
        durationMs: 3, retryCount: 0, providerRunId: `response_${calls}`, timestamp: new Date().toISOString(), error: null,
      };
    },
  };
  const measurement = await runActualVisibility({ adapter, context, prompts: generateIntentPrompts(context).slice(0, 2) });
  assert.equal(measurement.status, "partial");
  assert.equal(measurement.engineRuns.length, 2);
  assert.equal(measurement.engineRuns[1].error?.status, 429);
});

test("isolates an unexpected adapter exception so the remaining prompts are still stored", async () => {
  let calls = 0;
  const adapter: EngineAdapter = {
    provider: "Throwing API",
    model: "throwing-model",
    async run(): Promise<EngineResponse> {
      calls += 1;
      if (calls === 1) throw new Error("Unexpected adapter failure");
      return {
        provider: "Throwing API", model: "throwing-model", surfaceType: "api_with_search", responseText: "Northstar is listed.",
        sources: [], citations: [], usage: { inputTokens: 5, cachedInputTokens: 0, outputTokens: 5, totalTokens: 10 },
        estimatedCostMicros: null, durationMs: 1, retryCount: 0, providerRunId: "response_ok", timestamp: new Date().toISOString(), error: null,
      };
    },
  };
  const measurement = await runActualVisibility({ adapter, context, prompts: generateIntentPrompts(context).slice(0, 2) });
  assert.equal(measurement.status, "partial");
  assert.equal(measurement.engineRuns[0].error?.code, "adapter_error");
  assert.equal(measurement.engineRuns[1].providerRunId, "response_ok");
});

test("OpenRouter adapter retries a 429 and records returned sources, citations, usage, actual cost, and run ID", async () => {
  let requests = 0;
  const fetchImpl: typeof fetch = async (_input, init) => {
    requests += 1;
    assert.match(String(new Headers(init?.headers).get("authorization")), /^Bearer /);
    const request = JSON.parse(String(init?.body));
    assert.equal(request.model, OPENROUTER_TEST_MODEL);
    assert.deepEqual(request.usage, { include: true });
    assert.deepEqual(request.reasoning, { enabled: false });
    assert.deepEqual(request.plugins, [{ id: "web", max_results: 1 }]);
    assert.equal(request.tools, undefined);
    if (requests === 1) return new Response(JSON.stringify({ error: { code: "rate_limit", message: "Try again" } }), { status: 429, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({
      id: "generation_real_shape", model: OPENROUTER_TEST_MODEL,
      choices: [{ message: {
        content: "Northstar is listed.",
        annotations: [{ type: "url_citation", url_citation: { url: "https://source.example/a", title: "Source A", start_index: 0, end_index: 9 } }],
      } }],
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120, prompt_tokens_details: { cached_tokens: 20 }, cost: 0.010152 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const adapter = new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: OPENROUTER_TEST_MODEL, fetchImpl, maxRetries: 1, backoffBaseMs: 0 });
  const response = await adapter.run({ prompt: "Which options?", language: "en", country: "UK", useSearch: true });
  assert.equal(response.provider, "OpenRouter");
  assert.equal(response.model, OPENROUTER_TEST_MODEL);
  assert.equal(response.surfaceType, "api_with_search");
  assert.equal(response.retryCount, 1);
  assert.equal(response.providerRunId, "generation_real_shape");
  assert.deepEqual(response.usage, { inputTokens: 100, cachedInputTokens: 20, outputTokens: 20, totalTokens: 120, reasoningTokens: null, visibleOutputTokens: null });
  assert.equal(response.sources[0].url, "https://source.example/a");
  assert.equal(response.citations[0].url, "https://source.example/a");
  assert.equal(response.estimatedCostMicros, 10_152);
});

test("OpenRouter adapter keeps absent citations and provider cost empty without fabrication", async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body));
    assert.deepEqual(request.plugins, [{ id: "web", max_results: 1 }]);
    return new Response(JSON.stringify({
      id: "generation_without_search", model: OPENROUTER_TEST_MODEL,
      choices: [{ message: { content: [{ type: "text", text: "A plain answer." }] } }],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const adapter = new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: OPENROUTER_TEST_MODEL, fetchImpl });
  const response = await adapter.run({ prompt: "Answer plainly", language: "en", country: "Global", useSearch: true });
  assert.equal(response.surfaceType, "api_without_search");
  assert.deepEqual(response.sources, []);
  assert.deepEqual(response.citations, []);
  assert.equal(response.estimatedCostMicros, null);
});

test("short visibility answers are final without continuation or summarization and keep at most two sources", async () => {
  let calls = 0;
  const fetchImpl: typeof fetch = async (_input, init) => {
    calls++;
    const request = JSON.parse(String(init?.body));
    assert.equal(request.max_tokens, 180);
    assert.deepEqual(request.reasoning, { enabled: false });
    assert.deepEqual(request.plugins, [{ id: "web", max_results: 1 }]);
    assert.match(request.messages[0].content, /No introduction, repeated question, chain-of-thought/);
    assert.match(request.messages[0].content, /at most 2 short paragraphs or 4 short bullets/);
    assert.match(request.messages[0].content, /at most 2 supporting sources/);
    assert.match(request.messages[0].content, /in Arabic/);
    return Response.json({ id: "short-answer", choices: [{ finish_reason: "stop", message: {
      content: "خيار مناسب.",
      annotations: ["a", "b", "c"].map((id) => ({ type: "url_citation", url_citation: { url: `https://source.example/${id}`, title: id } })),
    } }], usage: { prompt_tokens: 12, completion_tokens: 4, total_tokens: 16, cost: 0.0007 } });
  };
  const result = await new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: OPENROUTER_TEST_MODEL, fetchImpl })
    .run({ prompt: "ما الخيار المناسب؟", language: "ar", country: "Egypt", useSearch: true, maxOutputTokens: 180 });
  assert.equal(calls, 1);
  assert.equal(result.error, null);
  assert.equal(result.responseText, "خيار مناسب.");
  assert.equal(result.sources.length, 2);
  assert.equal(result.citations.length, 2);
  assert.equal(result.estimatedCostMicros, 700);
});

test("Qwen reasoning is removed before storage while citations and the final answer remain", async () => {
  assert.equal(decodeHtmlEntities("News &#8211; Arabic"), "News – Arabic");
  assert.equal(
    sanitizeProviderAnswer("The user wants current options.\nLet me search.\nFinal answer: Useful answer."),
    "Useful answer.",
  );
  const fetchImpl: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        id: "qwen-clean",
        model: "qwen/test",
        choices: [{
          message: {
            content: "The user wants...\n</think>\n## Final answer\n**Useful** answer &#8211; verified.",
            annotations: [{ type: "url_citation", url_citation: { url: "https://source.example/qwen", title: "Evidence" } }],
          },
        }],
        usage: { prompt_tokens: 2, completion_tokens: 3, total_tokens: 5 },
      }),
      { headers: { "content-type": "application/json" } },
    );
  const adapter = new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: "qwen/test", fetchImpl });
  const result = await runActualVisibility({
    adapter,
    context,
    prompts: [generateIntentPrompts(context)[0]],
  });
  assert.equal(result.engineRuns[0].responseText, "## Final answer\n**Useful** answer – verified.");
  assert.ok(!result.engineRuns[0].responseText?.includes("think"));
  assert.ok(!result.engineRuns[0].responseText?.includes("The user wants"));
  assert.equal(result.engineRuns[0].citations[0].url, "https://source.example/qwen");
});

test("empty HTTP 200 with exhausted reasoning budget stays failed and keeps usage, finish reason, and cost", async () => {
  let calls = 0;
  const adapter = new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: "qwen/test", fetchImpl: async () => {
    calls++;
    return Response.json({ id: "charged-empty", model: "qwen/test", choices: [{ finish_reason: "length", message: { content: "" } }],
      usage: { prompt_tokens: 100, completion_tokens: 1200, total_tokens: 1300, completion_tokens_details: { reasoning_tokens: 1200 }, cost: 0.007 } });
  } });
  const result = await adapter.run({ prompt: "Which options?", language: "en", country: "UK", useSearch: true });
  assert.equal(calls, 1);
  assert.equal(result.error?.code, "empty_final_response");
  assert.equal(result.responseText, null);
  assert.equal(result.finishReason, "length");
  assert.equal(result.usage.inputTokens, 100);
  assert.equal(result.usage.outputTokens, 1200);
  assert.equal(result.usage.reasoningTokens, 1200);
  assert.equal(result.usage.visibleOutputTokens, 0);
  assert.equal(result.estimatedCostMicros, 7_000);
  assert.equal(result.providerRunId, "charged-empty");
  assert.equal(result.retryCount, 0);
});

test("thinking-only content fails while a marked final answer is accepted without exposing reasoning", async () => {
  let calls = 0;
  const adapter = new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: "qwen/test", fetchImpl: async () => {
    calls++;
    return Response.json({ id: `reasoning-${calls}`, choices: [{ finish_reason: "stop", message: { content: calls === 1
      ? "Thinking Process:\nFirst I should analyze the options.\nThen I should compare them."
      : "Thinking Process:\nFirst I should analyze the options.\nFinal Answer: Northstar is recommended." } }],
      usage: { completion_tokens: 40, completion_tokens_details: { reasoning_tokens: 20 }, cost: 0.002 } });
  } });
  const request = { prompt: "Which options?", language: "en", country: "UK", useSearch: true };
  const failed = await adapter.run(request);
  assert.equal(failed.error?.code, "reasoning_only_response");
  assert.equal(failed.responseText, null);
  assert.equal(failed.estimatedCostMicros, 2_000);
  const passed = await adapter.run(request);
  assert.equal(passed.error, null);
  assert.equal(passed.responseText, "Northstar is recommended.");
  assert.ok(!passed.responseText?.includes("Thinking Process"));
});

test("discovery JSON must parse before the adapter reports success", async () => {
  const input: TargetInput = { input: "Ada Example", kind: "person", context: "", language: "en", websiteUrl: null };
  const source = "https://source.example/ada";
  const valid = JSON.stringify({ status: "resolved", candidates: [{ kind: "person", name: "Ada Example", description: "Researcher", category: "Analytics", aliases: [], country: "Global", websiteUrl: null, sources: [source] }] });
  let calls = 0;
  const adapter = new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: "qwen/test", fetchImpl: async () => {
    calls++;
    return Response.json({ id: `discovery-${calls}`, choices: [{ message: { content: calls === 1 ? "not valid JSON" : valid,
      annotations: [{ type: "url_citation", url_citation: { url: source, title: "Profile" } }] } }], usage: { cost: 0.001 } });
  } });
  const request = { prompt: "Resolve identity", language: "en", country: "Global", useSearch: true, expectedFormat: "discovery_json" as const };
  const invalid = await adapter.run(request);
  assert.equal(invalid.error?.code, "invalid_final_response");
  assert.equal(invalid.estimatedCostMicros, 1_000);
  const parsed = await adapter.run(request);
  assert.equal(parsed.error, null);
  assert.equal(parseTargetDiscovery(parsed, input).status, "resolved");
});

test("truncated structured discovery fails once with the same token cap and provider cost", async () => {
  let calls = 0;
  const adapter = new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: OPENROUTER_TEST_MODEL, fetchImpl: async (_input, init) => {
    calls++;
    const request = JSON.parse(String(init?.body));
    assert.equal(request.max_tokens, 600);
    assert.deepEqual(request.reasoning, { enabled: false });
    assert.deepEqual(request.plugins, [{ id: "web", max_results: 1 }]);
    return Response.json({ id: "truncated-discovery", choices: [{ finish_reason: "length", message: { content: '{"status":"unresolved","candidates":[]}' } }], usage: { cost: 0.003 } });
  } });
  const result = await adapter.run({ prompt: "Resolve identity", language: "en", country: "Global", useSearch: true, expectedFormat: "discovery_json" });
  assert.equal(calls, 1);
  assert.equal(result.error?.code, "invalid_final_response");
  assert.equal(result.responseText, null);
  assert.equal(result.estimatedCostMicros, 3_000);
});

test("a billed empty final answer is excluded from visibility scoring", async () => {
  let calls = 0;
  const adapter = new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: "qwen/test", fetchImpl: async () => {
    calls++;
    return Response.json({ id: `score-${calls}`, choices: [{ message: { content: calls === 1 ? "Northstar is recommended." : "",
      annotations: [{ type: "url_citation", url_citation: { url: "https://source.example/a", title: "Evidence" } }] } }],
      usage: { cost: 0.001 } });
  } });
  const measurement = await runActualVisibility({ adapter, context, prompts: generateIntentPrompts(context).slice(0, 2) });
  assert.equal(measurement.status, "partial");
  assert.equal(measurement.score, 100);
  assert.equal(measurement.engineRuns[1].error?.code, "empty_final_response");
  assert.equal(measurement.engineRuns[1].estimatedCostMicros, 1_000);
});

test("OpenRouter adapter labels a run without an executed search accurately", async () => {
  const fetchImpl: typeof fetch = async (_input, init) => {
    const request = JSON.parse(String(init?.body));
    assert.equal(request.plugins, undefined);
    assert.equal(request.max_tool_calls, undefined);
    return new Response(JSON.stringify({
      id: "generation_no_tool", model: OPENROUTER_TEST_MODEL,
      choices: [{ message: { content: "A plain answer." } }],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const response = await new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: OPENROUTER_TEST_MODEL, fetchImpl })
    .run({ prompt: "Answer plainly", language: "en", country: "Global", useSearch: false });
  assert.equal(response.surfaceType, "api_without_search");
});

test("OpenRouter adapter records bounded timeout and provider failures", async () => {
  const timeoutFetch: typeof fetch = async (_input, init) => new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")), { once: true });
  });
  const timedOut = await new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: OPENROUTER_TEST_MODEL, fetchImpl: timeoutFetch, timeoutMs: 1, maxRetries: 0 })
    .run({ prompt: "Timeout", language: "en", country: "Global", useSearch: true });
  assert.equal(timedOut.error?.code, "timeout");
  assert.equal(timedOut.retryCount, 0);
  assert.equal(timedOut.responseText, null);

  const providerFetch: typeof fetch = async () => new Response(JSON.stringify({ error: { code: "invalid_model", message: "Model unavailable" } }), { status: 400, headers: { "content-type": "application/json" } });
  const failed = await new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: OPENROUTER_TEST_MODEL, fetchImpl: providerFetch, maxRetries: 2 })
    .run({ prompt: "Failure", language: "en", country: "Global", useSearch: true });
  assert.equal(failed.error?.code, "invalid_model");
  assert.equal(failed.error?.retryable, false);
  assert.equal(failed.retryCount, 0);
});

test("OpenRouter adapter requires both server-side configuration values", () => {
  assert.throws(() => new OpenRouterEngineAdapter({ apiKey: "", model: OPENROUTER_TEST_MODEL }), /OPENROUTER_API_KEY/);
  assert.throws(() => new OpenRouterEngineAdapter({ apiKey: "test-only-key", model: "" }), /OPENROUTER_MODEL/);
});

test("cost calculation uses only actual provider cost and returns null when unavailable", () => {
  assert.equal(actualProviderCostMicros(0.010152), 10_152);
  assert.equal(actualProviderCostMicros(0), 0);
  assert.equal(actualProviderCostMicros(undefined), null);
  assert.equal(actualProviderCostMicros(-1), null);
});

test("provider cost conversion rejects overflow and unsafe integer microdollars", () => {
  for (const invalid of [Number.MAX_VALUE, 1e308, 1e10, Infinity, NaN, "0.001"]) {
    assert.equal(actualProviderCostMicros(invalid), null, String(invalid));
  }
  assert.equal(actualProviderCostMicros(0.000001), 1);
  assert.equal(actualProviderCostMicros(1e9), 1e15);
});


test("OpenRouter rejects oversized declared provider bodies without parsing or retrying", async () => {
  let cancelled = false;
  let calls = 0;
  const fetchImpl: typeof fetch = async () => {
    calls++;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { controller.enqueue(new Uint8Array([123])); },
      cancel() { cancelled = true; },
    });
    return new Response(stream, { headers: { "Content-Length": "1048577", "Content-Type": "application/json" } });
  };
  const result = await new OpenRouterEngineAdapter({
    apiKey: "mock-only", model: OPENROUTER_TEST_MODEL, fetchImpl, maxRetries: 2,
  }).run({ prompt: "Answer briefly", language: "en", country: "Global", useSearch: false });
  assert.equal(result.error?.code, "response_too_large");
  assert.equal(result.estimatedCostMicros, null);
  assert.equal(result.responseText, null);
  assert.equal(result.retryCount, 0);
  assert.equal(calls, 1);
  assert.equal(cancelled, true);
});

test("OpenRouter stops an undeclared oversized response stream before buffering it", async () => {
  let chunks = 0;
  let cancelled = false;
  const fetchImpl: typeof fetch = async () => new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      chunks++;
      controller.enqueue(new Uint8Array(131_072).fill(97));
      if (chunks === 32) controller.close();
    },
    cancel() { cancelled = true; },
  }), { headers: { "Content-Type": "application/json" } });
  const result = await new OpenRouterEngineAdapter({
    apiKey: "mock-only", model: OPENROUTER_TEST_MODEL, fetchImpl, maxRetries: 0,
  }).run({ prompt: "Answer briefly", language: "en", country: "Global", useSearch: false });
  assert.equal(result.error?.code, "response_too_large");
  assert.equal(result.estimatedCostMicros, null);
  assert.equal(result.responseText, null);
  assert.ok(chunks < 32, "stream cancelled well before full remote payload");
  assert.equal(cancelled, true);
});

test("OpenRouter bounded JSON decoding preserves split Arabic text and real cost", async () => {
  const reply = "مرحبًا بالعالم";
  const payload = new TextEncoder().encode(JSON.stringify({
    id: "split-utf8", choices: [{ message: { content: reply } }], usage: { cost: 0.0012 },
  }));
  const split = payload.findIndex((byte) => byte >= 0x80);
  assert.ok(split > 0);
  const fetchImpl: typeof fetch = async () => new Response(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(payload.slice(0, split + 1));
      controller.enqueue(payload.slice(split + 1));
      controller.close();
    },
  }), { headers: { "Content-Type": "application/json" } });
  const result = await new OpenRouterEngineAdapter({
    apiKey: "mock-only", model: OPENROUTER_TEST_MODEL, fetchImpl,
  }).run({ prompt: "أجب بالعربية", language: "ar", country: "Global", useSearch: false });
  assert.equal(result.error, null);
  assert.equal(result.responseText, reply);
  assert.equal(result.estimatedCostMicros, 1200);
});


test("readiness canonical scoring rejects unsafe or broken href values but accepts public relative and entity-encoded URLs", async () => {
  const originalFetch = globalThis.fetch;
  try {
    const cases = [
      { href: "/articles?lang=ar", valid: true, expected: "https://fixture.example/articles?lang=ar" },
      { href: "https://fixture.example/page?x=1&amp;y=2", valid: true, expected: "https://fixture.example/page?x=1&y=2" },
      { href: "https://other.example/page?x=1&amp;y=2", valid: false },
      { href: "", valid: false },
      { href: "#section", valid: false },
      { href: "javascript:alert(1)", valid: false },
      { href: "https://localhost/private", valid: false },
      { href: "http://127.0.0.1/private", valid: false },
      { href: "https://fixture.example:8443/private", valid: false },
      { href: "https://user:secret@fixture.example/", valid: false },
      { href: "https://fixture.example/page#fragment", valid: false },
      { href: "&nbsp;&#32;&#x9;", valid: false },
      { href: "&#32;#section", valid: false },
      { href: "&#32;&#35;", valid: false },
      { href: "/page#", valid: false },
      { href: "&#32;/articles?lang=ar&#32;", valid: true, expected: "https://fixture.example/articles?lang=ar" },
      { href: "/articles%23archive", valid: true, expected: "https://fixture.example/articles%23archive" },
    ];
    for (const { href, valid, expected } of cases) {
      const pageHtml = `<!doctype html><html lang="en"><head><title>Fixture site for canonical testing</title>
        <link rel="canonical" href="${href}"></head><body><h1>Fixture page</h1></body></html>`;
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>', { headers: { "content-type": "application/xml" } });
        return new Response(pageHtml, { headers: { "content-type": "text/html; charset=utf-8" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const finding = result.findings.find((item) => item.code === "canonical");
      assert.ok(finding, "canonical readiness finding is required");
      assert.equal(finding.status, valid ? "pass" : "fail", href);
      assert.equal(finding.awardedPoints, valid ? 7 : 0, href);
      if (expected) assert.equal(finding.evidence, expected);
      assert.equal(result.requestCount, 3, href);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("readiness trusts only live head metadata, not comments, inert examples, or body tags", async () => {
  const originalFetch = globalThis.fetch;
  const description = "Northstar provides reliable retail analytics, inventory planning, and demand forecasting for merchants.";
  const metadata = '<meta name="description" content="' + description + '">' +
    '<meta property="og:title" content="Northstar retail analytics">' +
    '<meta property="og:description" content="Demand forecasting for merchants">';
  const noindex = '<meta name="robots" content="noindex">';
  const html = (head: string, body = "<h1>Northstar</h1>") =>
    '<!doctype html><html lang="en"><head><title>Northstar analytics</title>' + head + '</head><body>' + body + '</body></html>';
  const cases = [
    { label: "HTML comment", markup: html("<!-- " + metadata + noindex + " -->"), valid: false, blocked: false },
    { label: "script text", markup: html('<script type="text/plain">' + metadata + noindex + '</script>'), valid: false, blocked: false },
    { label: "style example", markup: html("<style>" + metadata + noindex + "</style>"), valid: false, blocked: false },
    { label: "template content", markup: html("<template>" + metadata + noindex + "</template>"), valid: false, blocked: false },
    { label: "noscript example", markup: html("<noscript>" + metadata + noindex + "</noscript>"), valid: false, blocked: false },
    { label: "body meta", markup: html("", metadata + noindex + "<h1>Northstar</h1>"), valid: false, blocked: false },
    { label: "commented fake head", markup: "<!-- <head>" + metadata + noindex + "</head> -->" + html(""), valid: false, blocked: false },
    { label: "no document head", markup: "<!doctype html><html><body>" + metadata + noindex + "</body></html>", valid: false, blocked: false },
    { label: "fake head inside body", markup: "<!doctype html><html><body><head>" + metadata + noindex + "</head></body></html>", valid: false, blocked: false },
    { label: "fake head in textarea before explicit head", markup: "<!doctype html><html><textarea><head>" + metadata + noindex + "</head></textarea><head></head><body>Northstar</body></html>", valid: false, blocked: false },
    { label: "textarea containing fake head metadata", markup: html("", "<textarea><head>" + metadata + noindex + "</head></textarea>"), valid: false, blocked: false },
    { label: "real head before fake body head", markup: html(metadata, "<head>" + noindex + "</head><h1>Northstar</h1>"), valid: true, blocked: false },
    { label: "real document head", markup: html(metadata), valid: true, blocked: false },
    { label: "mixed-case live tags", markup: html('<META PROPERTY="og:title" CONTENT="Northstar"><META CONTENT="Merchants" PROPERTY="og:description"><META CONTENT="' + description + '" NAME="description">'), valid: true, blocked: false },
    { label: "real global noindex", markup: html(metadata + noindex), valid: true, blocked: true },
  ];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(entry.markup, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const descriptionFinding = result.findings.find((finding) => finding.code === "meta_description");
      const socialFinding = result.findings.find((finding) => finding.code === "open_graph");
      const robotsFinding = result.findings.find((finding) => finding.code === "robots_policy");
      assert.ok(descriptionFinding && socialFinding && robotsFinding, entry.label);
      assert.equal(descriptionFinding.awardedPoints, entry.valid ? 7 : 0, entry.label);
      assert.equal(socialFinding.awardedPoints, entry.valid ? 6 : 0, entry.label);
      assert.equal(robotsFinding.status, entry.blocked ? "fail" : "pass", entry.label);
      assert.equal(result.requestCount, 3, entry.label);
      if (entry.valid) assert.equal(result.discoveredContext.description.value, description, entry.label);
      else assert.notEqual(result.discoveredContext.description.value, description, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness requires an actual typed JSON-LD node before awarding schema points", async () => {
  const originalFetch = globalThis.fetch;
  const cases: Array<{ label: string; data: unknown; points: [number, number, number] }> = [
    { label: "context only", data: { "@context": "https://schema.org" }, points: [0, 0, 0] },
    { label: "id only", data: { "@id": "https://fixture.example/#entity" }, points: [0, 0, 0] },
    { label: "empty type", data: { "@type": "" }, points: [0, 0, 0] },
    { label: "whitespace type", data: { "@type": "  " }, points: [0, 0, 0] },
    { label: "empty type array", data: { "@type": [] }, points: [0, 0, 0] },
    { label: "non-string type", data: { "@type": { value: "Organization" } }, points: [0, 0, 0] },
    { label: "invalid type array", data: { "@type": [null, 42, ""] }, points: [0, 0, 0] },
    { label: "graph without types", data: { "@graph": [{ "@id": "#entity" }] }, points: [0, 0, 0] },
    { label: "untyped array", data: [{ "@context": "https://schema.org" }, { "@id": "#entity" }], points: [0, 0, 0] },
    { label: "typed organization", data: { "@type": "Organization", name: "Northstar" }, points: [8, 8, 0] },
    { label: "typed array", data: [{ "@id": "#entity" }, { "@type": "FAQPage" }], points: [8, 0, 8] },
    { label: "typed graph", data: { "@context": "https://schema.org", "@graph": [{ "@id": "#a" }, { "@type": "Organization" }] }, points: [8, 8, 0] },
    { label: "nonempty type in array", data: { "@type": ["", "Organization"] }, points: [8, 8, 0] },
    { label: "generic typed item", data: { "@type": "Thing" }, points: [8, 0, 0] },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html lang="en"><head><title>Northstar structured data test</title>' +
        '<script type="application/ld+json">' + JSON.stringify(entry.data) + '</script>' +
        '</head><body><h1>Northstar</h1></body></html>';
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      for (const [index, code] of ["structured_data", "organization_entity", "answer_structure"].entries()) {
        const finding = result.findings.find((item) => item.code === code);
        assert.ok(finding, entry.label + ": missing " + code);
        assert.equal(finding.awardedPoints, entry.points[index], entry.label + ": " + code);
      }
      assert.match(result.findings.find((item) => item.code === "structured_data")!.evidence,
        /\(1 inspected\)/, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness ignores inert JSON-LD examples but accepts genuine head and body scripts", async () => {
  const originalFetch = globalThis.fetch;
  const organization = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Northstar"}</script>';
  const faq = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"FAQPage"}</script>';
  const cases: Array<{ label: string; head?: string; body?: string; points: [number, number, number]; inspected: number }> = [
    { label: "HTML comment", body: "<!-- " + organization + faq + " -->", points: [0, 0, 0], inspected: 0 },
    { label: "template", body: "<template>" + organization + faq + "</template>", points: [0, 0, 0], inspected: 0 },
    { label: "noscript", body: "<noscript>" + organization + faq + "</noscript>", points: [0, 0, 0], inspected: 0 },
    { label: "textarea", body: "<textarea>" + organization + faq + "</textarea>", points: [0, 0, 0], inspected: 0 },
    { label: "style example", head: "<style>" + organization + "</style>", points: [0, 0, 0], inspected: 0 },
    { label: "other script type", body: '<script type="text/plain">' + organization + "</script>", points: [0, 0, 0], inspected: 0 },
    { label: "malformed JSON-LD", head: '<script type="application/ld+json">{invalid}</script>', points: [0, 0, 0], inspected: 1 },
    { label: "active head scripts", head: organization + faq, points: [8, 8, 8], inspected: 2 },
    { label: "active body, attribute order, unquoted mixed-case type", body: '<script data-test="yes" TYPE=APPLICATION/LD+JSON>{"@type":"Organization"}</script>', points: [8, 8, 0], inspected: 1 },
    { label: "entity-encoded JSON-LD type", head: '<script type="application/ld&#43;json">{"@type":"Organization"}</script>', points: [8, 8, 0], inspected: 1 },
    { label: "double-encoded JSON-LD type", head: '<script type="application/ld&amp;#43;json">{"@type":"Organization"}</script>', points: [0, 0, 0], inspected: 0 },
    { label: "active body closing-tag whitespace", body: '<script type="application/ld+json">{"@type":"Organization"}</script >', points: [8, 8, 0], inspected: 1 },
    { label: "mixed inactive FAQ and active Organization", body: "<template>" + faq + "</template>" + organization, points: [8, 8, 0], inspected: 1 },
    { label: "nested template hides both scripts", body: "<template><template>" + faq + "</template>" + organization + "</template>", points: [0, 0, 0], inspected: 0 },
    { label: "active script after outer template", body: "<template><template></template>" + faq + "</template>" + organization, points: [8, 8, 0], inspected: 1 },
    { label: "template close inside comment", body: "<template><!-- </template> -->" + faq + "</template>", points: [0, 0, 0], inspected: 0 },
    { label: "template close inside raw text", body: '<template><script type="text/plain">"</template>"</script>' + faq + "</template>", points: [0, 0, 0], inspected: 0 },
    { label: "template close inside quoted attribute", body: "<template><div data-note='</template>'></div>" + faq + "</template>", points: [0, 0, 0], inspected: 0 },
    { label: "unclosed outer template", body: "<template><template></template>" + organization, points: [0, 0, 0], inspected: 0 },
    { label: "template-like custom element stays active", body: "<template-example>" + faq + "</template-example>", points: [8, 0, 8], inspected: 1 },
    { label: "script lookalike in attribute", body: "<div data-example='" + organization + "'></div>", points: [0, 0, 0], inspected: 0 },
    { label: "script lookalike in title", head: "<title>" + organization + "</title>", points: [0, 0, 0], inspected: 0 },
    { label: "quoted delimiter before type", head: '<script data-note="a > b" type="application/ld+json">{"@type":"Organization"}</script>', points: [8, 8, 0], inspected: 1 },
    { label: "custom element is not script", body: '<script-example type="application/ld+json">{"@type":"Organization"}</script>', points: [0, 0, 0], inspected: 0 },
    { label: "attribute lookalike followed by genuine script", body: "<div data-example='" + faq + "'></div>" + organization, points: [8, 8, 0], inspected: 1 },
    { label: "comment-like string in JSON must not be removed", body: '<script type="application/ld+json">{"@type":"Org<!--example-->anization"}</script>', points: [8, 0, 0], inspected: 1 },
    { label: "unclosed script is not inspected", body: '<script type="application/ld+json">{"@type":"Organization"}', points: [0, 0, 0], inspected: 0 },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html lang="en"><head><title>Northstar structured data fixture</title>' +
        (entry.head || "") + '</head><body><h1>Northstar</h1>' + (entry.body || "") + "</body></html>";
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const codes = ["structured_data", "organization_entity", "answer_structure"];
      for (const [index, code] of codes.entries()) {
        const finding = result.findings.find((item) => item.code === code);
        assert.ok(finding, entry.label + ": missing " + code);
        assert.equal(finding.awardedPoints, entry.points[index], entry.label + ": " + code);
      }
      assert.match(result.findings.find((item) => item.code === "structured_data")!.evidence,
        new RegExp("\\(" + entry.inspected + " inspected\\)"), entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness counts only active body headings for H1 and question structure", async () => {
  const originalFetch = globalThis.fetch;
  const fake = "<h1>Sample fake heading</h1><h2>How does it work?</h2>";
  const cases: Array<{
    label: string; body: string; h1: number; answer: number;
    head?: string; preceding?: string; noBody?: boolean;
  }> = [
    { label: "commented example", body: "<!-- " + fake + " -->", h1: 0, answer: 0 },
    { label: "JavaScript example", body: "<script>const example = '" + fake + "';</script>", h1: 0, answer: 0 },
    { label: "CSS example", body: "<style>" + fake + "</style>", h1: 0, answer: 0 },
    { label: "template example", body: "<template>" + fake + "</template>", h1: 0, answer: 0 },
    { label: "noscript example", body: "<noscript>" + fake + "</noscript>", h1: 0, answer: 0 },
    { label: "textarea example", body: "<textarea>" + fake + "</textarea>", h1: 0, answer: 0 },
    { label: "head-only headings", head: fake, body: "", h1: 0, answer: 0 },
    { label: "headings outside body", preceding: fake, body: "", h1: 0, answer: 0 },
    { label: "missing body", noBody: true, body: "", head: fake, h1: 0, answer: 0 },
    { label: "fake body in title", head: "<title><body>" + fake + "</body></title>", body: "", h1: 0, answer: 0 },
    { label: "fake body in quoted attribute", preceding: "<div data-example='<body>" + fake + "</body>'></div>", body: "", h1: 0, answer: 0 },
    { label: "custom element is not body", preceding: "<body-example>" + fake + "</body-example>", body: "", h1: 0, answer: 0 },
    { label: "quoted closing body is not a boundary", body: "<div data-example='</body>'></div><h1>Real heading</h1><h2>How does it work?</h2>", h1: 6, answer: 8 },
    { label: "quoted delimiter in body opening", preceding: '<body data-example="a > b"><h1>Real heading</h1></body>', body: "", noBody: true, h1: 6, answer: 0 },
    { label: "nested template remains inert", body: "<template><template></template>" + fake + "</template>", h1: 0, answer: 0 },
    { label: "nested template then real heading", body: "<template><template></template>" + fake + "</template><h1>Real heading</h1>", h1: 6, answer: 0 },
    { label: "fake headings in quoted attribute", body: "<div data-example='" + fake + "'></div>", h1: 0, answer: 0 },
    { label: "custom heading element", body: "<h1-example>Fake</h1-example><h2-example>How?</h2-example>", h1: 0, answer: 0 },
    { label: "real H1 with quoted fake duplicate", body: "<h1>Real</h1><div data-example='" + fake + "'></div>", h1: 6, answer: 0 },
    { label: "quoted delimiter in heading opening", body: '<h1 data-note="a > b">Real</h1><h2 data-note="x > y">How does it work?</h2>', h1: 6, answer: 8 },
    { label: "empty heading with quoted inline attribute", body: '<h1><span data-note="a > b"></span></h1>', h1: 0, answer: 0 },
    { label: "quoted closing heading is not a boundary", body: "<h1><span data-note='</h1>'></span>Real</h1><h2><span data-note='</h2>'></span>كيف يعمل؟</h2>", h1: 6, answer: 8 },
    { label: "incomplete heading with fake quoted close", body: "<h1>Real<div data-note='</h1>'></div>", h1: 0, answer: 0 },
    { label: "real heading with inline Arabic text", body: "<h1>عنوان</h1><h3><strong>كيف</strong> يعمل؟</h3>", h1: 6, answer: 8 },
    { label: "visible H1", body: "<h1>Northstar analytics</h1>", h1: 6, answer: 0 },
    { label: "visible question heading", body: "<h2>How does Northstar work?</h2>", h1: 0, answer: 8 },
    { label: "visible H1 and question", body: "<h1>Northstar</h1><h2>How does it work?</h2>", h1: 6, answer: 8 },
    { label: "two visible H1s", body: "<h1>First</h1><h1>Second</h1>", h1: 3, answer: 0 },
    { label: "real H1 with commented duplicate", body: "<h1>Northstar</h1><!-- " + fake + " -->", h1: 6, answer: 0 },
    { label: "real question with scripted H1", body: "<h2>How does it work?</h2><script>" + fake + "</script>", h1: 0, answer: 8 },
  ];
  try {
    for (const entry of cases) {
      const head = "<!doctype html><html lang=\"en\"><head><title>Northstar heading fixture</title>" +
        (entry.head || "") + "</head>";
      const markup = head + (entry.preceding || "") +
        (entry.noBody ? "" : "<body>" + entry.body + "</body>") + "</html>";
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(markup, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const primary = result.findings.find((finding) => finding.code === "primary_heading");
      const answer = result.findings.find((finding) => finding.code === "answer_structure");
      assert.ok(primary, entry.label + ": primary heading finding missing");
      assert.ok(answer, entry.label + ": answer structure finding missing");
      assert.equal(primary.awardedPoints, entry.h1, entry.label + ": H1");
      assert.equal(answer.awardedPoints, entry.answer, entry.label + ": question heading");
      assert.equal(result.requestCount, 3, entry.label + ": unexpected network requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("readiness uses only active same-origin body anchors for identity and page sampling", async () => {
  const originalFetch = globalThis.fetch;
  const fakeAbout = '<a href="/about">About this site</a>';
  const cases: Array<{ label: string; head?: string; body: string; identity: number; links: string[] }> = [
    { label: "HTML comment", body: "<!-- " + fakeAbout + " -->", identity: 0, links: [] },
    { label: "script string", body: "<script>const example = '" + fakeAbout + "';</script>", identity: 0, links: [] },
    { label: "template content", body: "<template>" + fakeAbout + "</template>", identity: 0, links: [] },
    { label: "noscript content", body: "<noscript>" + fakeAbout + "</noscript>", identity: 0, links: [] },
    { label: "textarea example", body: "<textarea>" + fakeAbout + "</textarea>", identity: 0, links: [] },
    { label: "style example", body: "<style>" + fakeAbout + "</style>", identity: 0, links: [] },
    { label: "head-only anchor", head: fakeAbout, body: "", identity: 0, links: [] },
    { label: "plain text imitating an href", body: '<p>href="/about"</p>', identity: 0, links: [] },
    { label: "external About", body: '<a href="https://other.example/about">Other company</a>', identity: 0, links: [] },
    { label: "different-origin similar domain", body: '<a href="https://fixture.example.evil/about">Other site</a>', identity: 0, links: [] },
    { label: "anchor lookalike in quoted attribute", body: "<div data-example='" + fakeAbout + "'>Example</div>", identity: 0, links: [] },
    { label: "anchor lookalike inside title text", body: "<title>" + fakeAbout + "</title>", identity: 0, links: [] },
    { label: "custom element is not an anchor", body: '<a-example href="/about">Example</a-example>', identity: 0, links: [] },
    { label: "quoted delimiter before href", body: '<a data-example="a > b" href="/about">About</a>', identity: 6, links: ["https://fixture.example/about"] },
    { label: "quoted delimiter inside href", body: '<a href="/about/a>b">About</a>', identity: 6, links: ["https://fixture.example/about/a%3Eb"] },
    { label: "fake anchor plus genuine Services", body: "<div data-example='" + fakeAbout + "'>Example</div>" + '<a href="/services">Services</a>', identity: 0, links: ["https://fixture.example/services"] },
    { label: "framework href lookalike", body: '<a @href="/about">Example</a><a .href="/contact">Example</a>', identity: 0, links: [] },
    { label: "prefixed href before real href", body: '<a data.href="/about" href="/services">Services</a>', identity: 0, links: ["https://fixture.example/services"] },
    { label: "valueless first href suppresses later duplicate", body: '<a href HREF="/about">Example</a>', identity: 0, links: [] },
    { label: "real About", body: fakeAbout, identity: 6, links: ["https://fixture.example/about"] },
    { label: "relative Company", body: '<a href="./company/">Company</a>', identity: 6, links: ["https://fixture.example/company/"] },
    { label: "real Contact", body: '<a href="/contact">Contact</a>', identity: 6, links: ["https://fixture.example/contact"] },
    { label: "real unrelated internal page", body: '<a href="/services">Services</a>', identity: 0, links: ["https://fixture.example/services"] },
    { label: "fake About plus real Services", body: "<!-- " + fakeAbout + ' --><a href="/services">Services</a>', identity: 0, links: ["https://fixture.example/services"] },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html lang="en"><head><title>Fixture company</title>' +
        (entry.head || "") + "</head><body>" + entry.body + "</body></html>";
      globalThis.fetch = async (input) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (pathname === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const identity = result.findings.find((finding) => finding.code === "identity_paths");
      assert.ok(identity, entry.label + ": identity finding missing");
      assert.equal(identity.awardedPoints, entry.identity, entry.label + ": identity score");
      assert.deepEqual(result.internalLinks, entry.links, entry.label + ": sampled links");
      assert.equal(result.requestCount, 3, entry.label + ": unexpected network requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness counts visible body copy without inert content or markup examples", async () => {
  const originalFetch = globalThis.fetch;
  const fakeWords = Array(350).fill("phantomexample").join(" ");
  const realWords = Array(105).fill("realcontent").join(" ");
  const richWords = Array(305).fill("realcontent").join(" ");
  const cases: Array<{ label: string; body: string; expectedPoints: number; expectedCount: number; head?: string; preceding?: string; noBody?: boolean }> = [
    { label: "HTML comment", body: `<!-- ${fakeWords} -->`, expectedPoints: 0, expectedCount: 0 },
    { label: "script block", body: `<script type="text/plain">${fakeWords}</script>`, expectedPoints: 0, expectedCount: 0 },
    { label: "style block", body: `<style>${fakeWords}</style>`, expectedPoints: 0, expectedCount: 0 },
    { label: "template block", body: `<template>${fakeWords}</template>`, expectedPoints: 0, expectedCount: 0 },
    { label: "noscript example", body: `<noscript>${fakeWords}</noscript>`, expectedPoints: 0, expectedCount: 0 },
    { label: "textarea example", body: `<textarea>${fakeWords}</textarea>`, expectedPoints: 0, expectedCount: 0 },
    { label: "head-only copy", head: `<script type="text/plain">${fakeWords}</script>`, body: "", expectedPoints: 0, expectedCount: 0 },
    { label: "text outside body", preceding: `<p>${fakeWords}</p>`, body: "", expectedPoints: 0, expectedCount: 0 },
    { label: "missing body", noBody: true, body: "", preceding: `<p>${fakeWords}</p>`, expectedPoints: 0, expectedCount: 0 },
    { label: "visible paragraph", body: `<main><p>${realWords}</p></main>`, expectedPoints: 4, expectedCount: 105 },
    { label: "visible substantial content", body: `<article><p>${richWords}</p></article>`, expectedPoints: 8, expectedCount: 305 },
    { label: "inert words cannot boost a short body", body: `<p>${realWords}</p><!-- ${fakeWords} --><template>${fakeWords}</template>`, expectedPoints: 4, expectedCount: 105 },
    { label: "mixed visible and scripted text", body: `<p>${realWords}</p><script>${fakeWords}</script><style>${fakeWords}</style>`, expectedPoints: 4, expectedCount: 105 },
  ];
  try {
    for (const entry of cases) {
      const html = `<!doctype html><html lang="en"><head><title>Fixture content depth</title>${entry.head ?? ""}</head>${entry.preceding ?? ""}${entry.noBody ? "" : `<body>${entry.body}</body>`}</html>`;
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const depth = result.findings.find((item) => item.code === "content_depth");
      assert.ok(depth, entry.label + ": missing content finding");
      assert.equal(depth.awardedPoints, entry.expectedPoints, entry.label + ": readiness points");
      assert.match(depth.evidence, new RegExp(`\\b${entry.expectedCount} visible words\\b`), entry.label + ": reported word count");
      assert.equal(result.pageText.includes("phantomexample"), false, entry.label + ": inert text leaked into sampled content");
      assert.equal(result.pageText.includes("realcontent"), entry.expectedCount > 0, entry.label + ": real content missing");
      assert.equal(result.requestCount, 3, entry.label + ": extra HTTP requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("readiness document-language scoring ignores inert and non-root html tags", async () => {
  const originalFetch = globalThis.fetch;
  const page = (opening: string, prefix = "", suffix = "") =>
    '<!doctype html>' + prefix + opening +
    "<head><title>Document language fixture</title></head><body><h1>Fixture page</h1>" +
    suffix + "</body></html>";
  const cases: Array<{ label: string; html: string; language: string }> = [
    { label: "valid double-quoted language", html: page('<html lang="ar">'), language: "ar" },
    { label: "valid single-quoted mixed-case root", html: page("<HTML dir='ltr' LANG='en-GB'>"), language: "en-GB" },
    { label: "valid unquoted language", html: page("<html lang=fr>"), language: "fr" },
    { label: "empty language", html: page('<html lang="">'), language: "" },
    { label: "encoded blank language", html: page('<html lang="&nbsp;&#32;&#x9;">'), language: "" },
    { label: "encoded padded Arabic", html: page('<html lang="&#32;ar-SA&nbsp;">'), language: "ar-SA" },
    { label: "encoded hyphen", html: page('<html lang="zh&#45;Hant-TW">'), language: "zh-Hant-TW" },
    { label: "multiple language tokens", html: page('<html lang="ar en">'), language: "" },
    { label: "underscore locale", html: page('<html lang="en_US">'), language: "" },
    { label: "empty subtag", html: page('<html lang="en--GB">'), language: "" },
    { label: "numeric language", html: page('<html lang="123">'), language: "" },
    { label: "private-use language", html: page('<html lang="x-example">'), language: "x-example" },
    { label: "missing language", html: page("<html>"), language: "" },
    { label: "data-lang is not a language declaration", html: page('<html data-lang="ar">'), language: "" },
    { label: "quoted greater-than before language", html: page('<html data-note="a > b" lang="ar">'), language: "ar" },
    { label: "quoted head boundary before language", html: page('<html data-note="<head>" lang="ar">'), language: "ar" },
    { label: "quoted body boundary before language", html: page('<html data-note="<body>" lang="en">'), language: "en" },
    { label: "fake root in quoted attribute", html: page("<html>", "<div data-note='<html lang=fr>'></div>"), language: "" },
    { label: "custom element is not root", html: page("<html>", '<html-example lang="fr"></html-example>'), language: "" },
    { label: "nested template remains inert", html: page("<html>", '<template><template></template><html lang="fr"></template>'), language: "" },
    { label: "real root after nested template", html: page('<html lang="ar">', '<template><template></template><html lang="fr"></template>'), language: "ar" },
    { label: "fake root in title RCDATA", html: page("<html>", '<title><html lang="fr"></title>'), language: "" },
    { label: "fake root in HTML comment", html: page("<html>", '<!-- <html lang="fr"> -->'), language: "" },
    { label: "fake root in script", html: page("<html>", '<script type="text/plain"><html lang="fr"></script>'), language: "" },
    { label: "fake root in template", html: page("<html>", '<template><html lang="fr"></template>'), language: "" },
    { label: "fake root in noscript", html: page("<html>", '<noscript><html lang="fr"></noscript>'), language: "" },
    { label: "fake root in textarea", html: page("<html>", '<textarea><html lang="fr"></textarea>'), language: "" },
    { label: "fake root in body", html: page("<html>", "", '<html lang="fr">'), language: "" },
    { label: "no root, fake html inside body", html: '<!doctype html><body><html lang="fr"></body>', language: "" },
    { label: "comment before real root", html: page('<html lang="ar">', '<!-- <html lang="fr"> -->'), language: "ar" },
    { label: "script before real root", html: page('<html lang="ar">', '<script><html lang="fr"></script>'), language: "ar" },
  ];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(entry.html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const finding = result.findings.find((item) => item.code === "html_language");
      assert.ok(finding, entry.label + ": missing document-language finding");
      assert.equal(finding.awardedPoints, entry.language ? 5 : 0, entry.label);
      assert.equal(finding.status, entry.language ? "pass" : "fail", entry.label);
      assert.equal(finding.evidence, entry.language ? "lang=" + entry.language : "The html element has no usable lang attribute.", entry.label);
      assert.equal(result.requestCount, 3, entry.label + ": unexpected HTTP requests");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("website identity discovery ignores inert markup but preserves active JSON-LD and visible offerings", async () => {
  const originalFetch = globalThis.fetch;
  const fakeSchema = '<script type="application/ld+json">{"@type":"Organization","name":"Ghost Corp","url":"https://fixture.example/"}</script>';
  const fakeMeta = '<meta property="og:site_name" content="Ghost Corp">';
  const fakeOffering = '<a href="/services/ghost">Ghost Offering</a>';
  const realSchema = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Northstar","url":"https://fixture.example/"}</script>';
  const cases: Array<{ label: string; head?: string; body?: string; realSchema?: boolean }> = [
    { label: "commented schema and metadata", head: "<!-- " + fakeSchema + fakeMeta + " -->" },
    { label: "template schema and fake offering", body: "<template>" + fakeSchema + fakeMeta + fakeOffering + "</template>" },
    // Escape the inner closing script token so the HTML parser keeps the whole example inert.
    { label: "JavaScript string containing copyable markup", body: "<script>const example = " + JSON.stringify(fakeSchema + fakeMeta + fakeOffering).replaceAll("</script>", "<\\/script>") + ";</script>" },
    { label: "textarea examples", body: "<textarea>" + fakeSchema + fakeMeta + fakeOffering + "</textarea>" },
    { label: "body-only Open Graph tag", body: fakeMeta + "<p>Real website services.</p>" },
    { label: "double-encoded type is not JSON-LD", head: fakeSchema.replace('application/ld+json', 'application/ld&amp;#43;json') },
    { label: "active organization schema and real service", head: '<meta property="og:site_name" content="Northstar">' + realSchema,
      body: '<a href="/services/analytics">Forecasting analytics</a>', realSchema: true },
    { label: "active unquoted JSON-LD type", head: realSchema.replace('type="application/ld+json"', 'TYPE=APPLICATION/LD+JSON'), realSchema: true },
    { label: "active encoded JSON-LD type", head: realSchema.replace('application/ld+json', 'application/ld&#43;json'), realSchema: true },
    { label: "active JSON-LD with embedded HTML example", head:
      '<script type="application/ld+json">{"@type":"Organization","name":"Northstar","url":"https://fixture.example/","description":"<meta property=\u0027og:site_name\u0027 content=\u0027Ghost Corp\u0027>"}</script>',
      realSchema: true },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html lang="en"><head><title>Northstar | Business analytics</title>' +
        (entry.head ?? "") + '</head><body><h1>Northstar analytics</h1><p>Northstar provides business analytics.</p>' +
        (entry.body ?? "") + "</body></html>";
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt")
          return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml")
          return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      assert.deepEqual(result.identityCandidates.map((item) => item.name), ["Northstar"], entry.label);
      assert.equal(result.discoveredContext.brand.value, "Northstar", entry.label);
      assert.ok(!result.discoveredContext.offerings.value.includes("Ghost Offering"), entry.label);
      assert.equal(result.discoveredContext.offerings.value.includes("Forecasting analytics"),
        entry.label === "active organization schema and real service", entry.label);
      if (entry.realSchema) {
        assert.ok(result.identityCandidates[0].evidence.some((e) => e.includes("Organization structured data")),
          entry.label + ": active JSON-LD lost");
      }
      assert.equal(result.requestCount, 3, entry.label + ": unexpected network request");
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness confidence increases only for usable sitemap evidence", async () => {
  const originalFetch = globalThis.fetch;
  const cases: Array<{ label: string; response: () => Response; valid: boolean }> = [
    { label: "valid urlset", response: () => new Response("<urlset></urlset>"), valid: true },
    { label: "valid sitemap index", response: () => new Response("<sitemapindex></sitemapindex>"), valid: true },
    { label: "unescaped ampersand in loc", response: () => new Response("<urlset><url><loc>https://fixture.example/?x=1&y=2</loc></url></urlset>"), valid: false },
    { label: "undefined HTML entity", response: () => new Response("<urlset><url><loc>https://fixture.example/&nbsp;</loc></url></urlset>"), valid: false },
    { label: "missing entity semicolon", response: () => new Response("<urlset><url><loc>https://fixture.example/?x=1&amp</loc></url></urlset>"), valid: false },
    { label: "unescaped attribute ampersand", response: () => new Response("<urlset xmlns:x=\"https://fixture.example/?x=1&y=2\"/>"), valid: false },
    { label: "invalid numeric zero", response: () => new Response("<urlset><url><loc>&#0;</loc></url></urlset>"), valid: false },
    { label: "invalid numeric surrogate", response: () => new Response("<urlset><url><loc>&#xD800;</loc></url></urlset>"), valid: false },
    { label: "out of range numeric reference", response: () => new Response("<urlset><url><loc>&#x110000;</loc></url></urlset>"), valid: false },
    { label: "valid predefined and numeric references", response: () => new Response("<urlset xmlns:x=\"https://fixture.example/?x=1&amp;y=2\"><url><loc>https://fixture.example/?a=1&amp;b=2&#x1F600;&#65;</loc></url></urlset>"), valid: true },
    { label: "opaque ampersands in CDATA and comment", response: () => new Response("<urlset><!-- &unknown; --><url><loc><![CDATA[https://fixture.example/?x=1&y=2]]></loc></url></urlset>"), valid: true },
    { label: "valid escaped attribute and apostrophe", response: () => new Response("<urlset xmlns:x='https://fixture.example/?q=&quot;&apos;&lt;&gt;'><url><loc>https://fixture.example/</loc></url></urlset>"), valid: true },
    { label: "404 response", response: () => new Response("<urlset></urlset>", { status: 404 }), valid: false },
    { label: "partial response", response: () => new Response("<urlset></urlset>", { status: 206 }), valid: false },
    { label: "HTML fallback", response: () => new Response("<html><body>Not found</body></html>"), valid: false },
    { label: "incomplete XML", response: () => new Response("<urlset>"), valid: false },
    { label: "closing root only in unfinished comment", response: () => new Response("<urlset><!-- </urlset>"), valid: false },
    { label: "closing root only in unfinished CDATA", response: () => new Response("<urlset><![CDATA[</urlset>"), valid: false },
    { label: "closing root only in unfinished processing instruction", response: () => new Response("<sitemapindex><?fixture </sitemapindex>"), valid: false },
    { label: "real closing root after opaque content", response: () => new Response("<urlset><!-- </urlset> --><![CDATA[</urlset>]]></urlset><!-- trailing -->"), valid: true },
    { label: "self-closing root followed by comment", response: () => new Response("<urlset/><!-- trailing -->"), valid: true },
    { label: "CDATA outside root", response: () => new Response("<urlset></urlset><![CDATA[extra]]>"), valid: false },
    { label: "empty response", response: () => new Response(""), valid: false },
    { label: "network failure", response: () => { throw new Error("fixture offline"); }, valid: false },
  ];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return entry.response();
        return new Response('<html lang="en"><head><title>Fixture website</title></head><body><h1>Fixture</h1></body></html>', { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      assert.equal(result.confidence, entry.valid ? 86 : 81, entry.label);
      assert.equal(result.findings.find((finding) => finding.code === "xml_sitemap")?.awardedPoints, entry.valid ? 7 : 0, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness excludes metadata that is blank after entity decoding", async () => {
  const originalFetch = globalThis.fetch;
  const cases: Array<{ label: string; description: string; ogTitle: string; ogDescription: string; descriptionPoints: number; ogPoints: number }> = [
    { label: "named whitespace", description: "&nbsp;", ogTitle: "&nbsp;", ogDescription: "&nbsp;", descriptionPoints: 0, ogPoints: 0 },
    { label: "decimal whitespace", description: "&#32;&#160;", ogTitle: "Real title", ogDescription: "&#32;", descriptionPoints: 0, ogPoints: 0 },
    { label: "hex whitespace", description: "&#x20;&#xA0;", ogTitle: "&#x9;", ogDescription: "Real summary", descriptionPoints: 0, ogPoints: 0 },
    { label: "encoded padding cannot earn full description points", description: "&nbsp;".repeat(80) + "Short summary", ogTitle: "Real title", ogDescription: "Real summary", descriptionPoints: 4, ogPoints: 6 },
    { label: "Arabic text with entity padding", description: "&nbsp;خدمات تقنية للشركات&#160;", ogTitle: "خدمات تقنية", ogDescription: "&#32;حلول تقنية&#32;", descriptionPoints: 4, ogPoints: 6 },
    { label: "meaningful encoded punctuation", description: "Research &amp; analysis", ogTitle: "Research &amp; analysis", ogDescription: "Useful context", descriptionPoints: 4, ogPoints: 6 },
  ];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        const head = '<meta name="description" content="' + entry.description + '">' +
          '<meta property="og:title" content="' + entry.ogTitle + '">' +
          '<meta property="og:description" content="' + entry.ogDescription + '">';
        return new Response('<html lang="en"><head><title>Fixture website</title>' + head + '</head><body><h1>Fixture</h1></body></html>', { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      assert.equal(result.findings.find((finding) => finding.code === "meta_description")?.awardedPoints, entry.descriptionPoints, entry.label);
      assert.equal(result.findings.find((finding) => finding.code === "open_graph")?.awardedPoints, entry.ogPoints, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness normalizes decoded visible whitespace before scoring titles and body depth", async () => {
  const originalFetch = globalThis.fetch;
  const shortBody = Array(98).fill("content").join(" ");
  const longArabicBody = Array(300).fill("محتوى").join("&#32;");
  const cases = [
    { label: "encoded blank title and body", title: "&nbsp;".repeat(20), body: "&#32;&#160;&#x9;", titlePoints: 0, depthPoints: 0, wordCount: 0, pageText: "" },
    { label: "padding cannot earn title or depth points", title: "&nbsp;".repeat(20) + "Short", body: "&nbsp;" + shortBody + "&#160;", titlePoints: 4, depthPoints: 0, wordCount: 98, pageText: shortBody },
    { label: "internal whitespace collapses after decoding", title: "Useful&#32;&#32;website&#x9;title", body: "One&#32;&#160;two&#x9;three", titlePoints: 7, depthPoints: 0, wordCount: 3, pageText: "One two three" },
    { label: "Arabic content at threshold", title: "&#160;خدمات تقنية للشركات&#32;", body: longArabicBody, titlePoints: 7, depthPoints: 8, wordCount: 300, pageText: Array(300).fill("محتوى").join(" ") },
    { label: "meaningful escaped markup remains text", title: "Research &amp; analysis", body: "&lt;example&gt; &amp; text", titlePoints: 7, depthPoints: 0, wordCount: 3, pageText: "<example> & text" },
  ];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response('<html lang="en"><head><title>' + entry.title + '</title></head><body>' + entry.body + '</body></html>', { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      assert.equal(result.findings.find((finding) => finding.code === "title")?.awardedPoints, entry.titlePoints, entry.label);
      const depth = result.findings.find((finding) => finding.code === "content_depth");
      assert.equal(depth?.awardedPoints, entry.depthPoints, entry.label);
      assert.ok(depth?.evidence.includes(entry.wordCount + " visible words"), entry.label);
      assert.equal(result.pageText, entry.pageText, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness rejects JSON fallback documents instead of treating them as robots policies", async () => {
  const originalFetch = globalThis.fetch;
  const cases = [
    { label: "JSON API error", body: '{"error":"not found"}', mime: "application/json", readable: false, points: 0 },
    { label: "mislabeled JSON object", body: '  {"status":404}', mime: "text/plain", readable: false, points: 0 },
    { label: "JSON array fallback", body: '[{"message":"missing"}]', mime: "text/plain", readable: false, points: 0 },
    { label: "empty JSON object", body: '{}', mime: "application/json", readable: false, points: 0 },
    { label: "empty text policy", body: "", mime: "text/plain", readable: true, points: 7 },
    { label: "mislabeled valid text policy", body: "User-agent: *\nAllow: /", mime: "application/json", readable: true, points: 7 },
    { label: "unknown invalid line before real rules", body: "[ignored]\nUser-agent: *\nDisallow: /", mime: "text/plain", readable: true, points: 0 },
  ];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response(entry.body, { headers: { "content-type": entry.mime } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response('<html lang="en"><head><title>Fixture website</title></head><body><h1>Fixture</h1></body></html>', { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const robots = result.findings.find((finding) => finding.code === "robots_policy");
      assert.equal(robots?.awardedPoints, entry.points, entry.label);
      assert.equal(result.confidence, entry.readable ? 86 : 81, entry.label);
      assert.equal(robots?.evidence.includes("JSON fallback"), !entry.readable, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("HTML decoding preserves unknown named entities instead of inherited object properties", () => {
  for (const value of ["&constructor;", "&Constructor;", "&CONSTRUCTOR;", "&unknown;", "&toString;"]) {
    assert.equal(decodeHtmlEntities(value), value);
    assert.equal(sanitizeProviderAnswer(value, { decodeEntities: true }), value);
  }
  assert.equal(decodeHtmlEntities("خدمات &amp; حلول &#8211; &NBSP;"), "خدمات & حلول –  ");
  assert.equal(decodeHtmlEntities("&amp;constructor;"), "&constructor;");
});


test("website identity discovery handles deeply nested JSON-LD in document order", () => {
  const first = '{"@type":"Organization","name":"Northstar","url":"https://northstar.example/"}';
  const second = '{"@type":"Organization","name":"Northstar Labs","url":"https://northstar.example/"}';
  const nested = "[".repeat(20000) + first + "]".repeat(20000);
  const html = '<script type="application/ld+json">[' + nested + "," + second + ']</script>';
  const identities = discoverWebsiteIdentityCandidates({
    html,
    title: "",
    finalUrl: "https://northstar.example/",
  });
  assert.deepEqual(identities.map((item) => item.name), ["Northstar", "Northstar Labs"]);
});

test("website identity discovery handles wide root arrays without dropping valid evidence", () => {
  const html = '<script type="application/ld+json">[' +
    "null,".repeat(150000) +
    '{"@type":"Organization","name":"Northstar","url":"https://northstar.example/"}]</script>';
  const identities = discoverWebsiteIdentityCandidates({
    html,
    title: "",
    finalUrl: "https://northstar.example/",
  });
  assert.deepEqual(identities.map((item) => item.name), ["Northstar"]);
});


test("readiness honors the first duplicate HTML attribute rather than the last", async () => {
  const originalFetch = globalThis.fetch;
  const cases = [
    {
      label: "later values cannot manufacture positive readiness",
      root: '<html lang="" LANG="en">',
      head: '<meta name="robots" content="noindex" CONTENT="index">' +
        '<meta name="description" content="" CONTENT="A later description">' +
        '<link rel="canonical" href="https://other.example/" HREF="/">' +
        '<script type="text/plain" TYPE="application/ld+json">{"@type":"Organization","name":"Fixture"}</script>',
      points: [0, 0, 0, 0, 0],
    },
    {
      label: "prefixed attributes cannot manufacture readiness or block indexing",
      root: '<html :lang="en" .lang="ar">',
      head: '<meta @name="robots" content="noindex">' +
        '<meta .name="description" content="Fake summary">' +
        '<link rel="canonical" data.href="/">' +
        '<script ?type="application/ld+json">{"@type":"Organization"}</script>',
      points: [7, 0, 0, 0, 0],
    },
    {
      label: "prefixed attributes cannot hide legitimate later attributes",
      root: '<html .lang="invalid!" lang="ar">',
      head: '<meta .name="other" name="robots" content="noindex">' +
        '<meta @name="other" name="description" content="Useful summary">' +
        '<link rel="canonical" .href="https://other.example/" href="/">' +
        '<script ?type="text/plain" type="application/ld+json">{"@type":"Organization"}</script>',
      points: [0, 4, 7, 5, 8],
    },
    {
      label: "valueless first attributes suppress later duplicate values",
      root: '<html lang LANG="en">',
      head: '<meta name content="noindex" NAME="robots">' +
        '<meta name="description" content CONTENT="Fake summary">' +
        '<link rel="canonical" href HREF="/">' +
        '<script type TYPE="application/ld+json">{"@type":"Organization"}</script>',
      points: [7, 0, 0, 0, 0],
    },
    {
      label: "later values cannot hide legitimate readiness",
      root: '<html LANG="ar" lang="">',
      head: '<meta name="robots" CONTENT="index" content="noindex">' +
        '<meta name="description" CONTENT="Useful summary" content="">' +
        '<link rel="canonical" HREF="/" href="https://other.example/">' +
        '<script TYPE="application/ld+json" type="text/plain">{"@type":"Organization","name":"Fixture"}</script>',
      points: [7, 4, 7, 5, 8],
    },
  ];
  const codes = ["robots_policy", "meta_description", "canonical", "html_language", "structured_data"];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response(entry.root + '<head><title>Fixture website</title>' + entry.head +
          '</head><body><h1>Fixture</h1></body></html>', { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      assert.deepEqual(codes.map((code) => result.findings.find((finding) => finding.code === code)?.awardedPoints), entry.points, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness decodes head attribute selectors once before matching SEO signals", async () => {
  const originalFetch = globalThis.fetch;
  const cases = [
    {
      label: "encoded crawler name blocks indexing and encoded selectors are recognized",
      head: '<meta name="&#114;obots" content="noindex">' +
        '<meta name="descr&#x69;ption" content="Useful summary">' +
        '<meta property="og&#58;title" content="Fixture title">' +
        '<meta property="og&#x3a;description" content="Useful summary">' +
        '<link rel="alternate&#32;canon&#105;cal" href="/">',
      points: [0, 4, 6, 7],
    },
    {
      label: "encoded duplicate declarations remain ambiguous",
      head: '<meta name="&#x67;ooglebot" content="none">' +
        '<meta name="description" content="Useful summary">' +
        '<meta name="descr&#105;ption" content="Another summary">' +
        '<meta property="og:title" content="Fixture title">' +
        '<meta property="og&#58;title" content="Other title">' +
        '<meta property="og:description" content="Useful summary">' +
        '<link rel="canonical" href="/"><link rel="canonic&#97;l" href="/">',
      points: [0, 0, 0, 0],
    },
    {
      label: "double-encoded selectors are not real metadata",
      head: '<meta name="&amp;#114;obots" content="noindex">' +
        '<meta name="descr&amp;#105;ption" content="Useful summary">' +
        '<meta property="og&amp;#58;title" content="Fixture title">' +
        '<meta property="og:description" content="Useful summary">' +
        '<link rel="canonic&amp;#97;l" href="/">',
      points: [7, 0, 0, 0],
    },
  ];
  const codes = ["robots_policy", "meta_description", "open_graph", "canonical"];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response('<html lang="en"><head><title>Fixture website</title>' +
          entry.head + '</head><body><h1>Fixture</h1></body></html>', { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      assert.deepEqual(codes.map((code) => result.findings.find((finding) => finding.code === code)?.awardedPoints), entry.points, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("blank search answers cannot count as measured negatives or complete coverage", () => {
  const prompt = { id: "p1", intent: "recommendation" as const, question: "Which analytics tools?", language: "en", country: "Global" };
  const valid = { model: "test/model", promptId: prompt.id, intent: prompt.intent, prompt: prompt.question, language: prompt.language, country: prompt.country, error: null, responseText: "Other tools.", surfaceType: "api_with_search", analysis: { brandVisible: false } } as VisibilityEngineRun;
  for (const responseText of [null, "", " \n\t", "\u00a0"]) {
    const blank = { ...valid, responseText };
    assert.equal(aggregateActualVisibility([blank], 1).score, null);
    assert.equal(hasCompleteMeasurementCoverage([valid.model], [prompt], [blank]), false);
  }
  assert.equal(aggregateActualVisibility([valid], 1).score, 0);
  assert.equal(hasCompleteMeasurementCoverage([valid.model], [prompt], [valid]), true);
  const mentioned = { ...valid, responseText: "Northstar", analysis: { ...valid.analysis, brandVisible: true } };
  assert.deepEqual(aggregateActualVisibility([mentioned, { ...valid, responseText: " " }], 2), { status: "partial", score: 100, confidence: 50 });
});

test("advanced insights exclude blank observations from rates, citations, alternatives and recommendations", async () => {
  const prompt = { id: "p1", intent: "recommendation" as const, question: "Which analytics tools?", language: "en", country: "Global" };
  const valid = { id: "valid", model: "test/first", promptId: prompt.id, intent: prompt.intent, prompt: prompt.question, language: prompt.language, country: prompt.country, error: null, responseText: "Northstar", surfaceType: "api_with_search", citations: [], estimatedCostMicros: 100, analysis: { brandVisible: true, recommendationStatus: "recommended", competitorsMentioned: [] } } as unknown as VisibilityEngineRun;
  const blank = { ...valid, id: "blank", model: "test/second", responseText: " \t", citations: [{ url: "https://unverified.example/" }] as VisibilityEngineRun["citations"], analysis: { ...valid.analysis, brandVisible: false, competitorsMentioned: ["Spurious alternative"] } };
  const target: AnalysisTarget = { kind: "website", input: "https://northstar.example/", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: [], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const data = await buildAnalysisInsights({ target, policy: analysisPolicy("growth"), models: [valid.model, blank.model], prompts: [prompt], runs: [valid, blank], pages: [] });
  assert.equal(data.scope.coverageComplete, false);
  assert.equal(data.scope.recordedProviderCostMicros, 200);
  assert.equal(data.byEngine[0].mentionRate, 100);
  assert.equal(data.byEngine[1].observed, 0);
  assert.equal(data.byEngine[1].mentionRate, null);
  assert.equal(data.advanced?.agreement[0].unavailable[0], blank.model);
  assert.deepEqual(data.advanced?.agreement[0].absentFrom, []);
  assert.deepEqual(data.sources, []);
  assert.deepEqual(data.competitors, []);
  assert.deepEqual(data.actionPlan, []);
});

test("insight cost gaps count attempted provider calls, not skipped observations", async () => {
  const target: AnalysisTarget = { kind: "website", input: "https://northstar.example/", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: [], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const cases = [
    { code: "budget_exhausted", cost: null },
    { code: "model_rate_limited", cost: null },
    { code: "model_unavailable", cost: null },
    { code: "timeout", cost: null },
    { code: "network_error", cost: null },
    { code: "empty_response", cost: 123 },
    { code: null, cost: 0 },
    { code: null, cost: null },
  ];
  const prompts = cases.map((_, index) => ({ id: `p${index}`, intent: "recommendation" as const, question: `Which analytics tools ${index}?`, language: "en", country: "Global" }));
  const runs = cases.map(({ code, cost }, index) => ({
    id: `run-${index}`, model: "test/model", promptId: prompts[index].id, intent: prompts[index].intent,
    prompt: prompts[index].question, language: prompts[index].language, country: prompts[index].country,
    error: code ? { code, message: "Fixture", status: null, retryable: false } : null,
    responseText: code ? null : "Northstar", surfaceType: "api_with_search",
    citations: [], estimatedCostMicros: cost,
    analysis: { brandVisible: true, recommendationStatus: "recommended", competitorsMentioned: [] },
  } as unknown as VisibilityEngineRun));
  const input = { target, policy: analysisPolicy("growth"), models: ["test/model"], prompts, runs, pages: [] };
  const data = await buildAnalysisInsights(input);
  assert.equal(data.scope.missingCostRuns, 3);
  assert.equal(data.scope.recordedProviderCostMicros, 123);
  assert.equal(data.scope.coverageComplete, false);
  assert.equal(data.byEngine[0].attempted, cases.length);
  assert.equal(data.byEngine[0].observed, 2);
  const skippedOnly = await buildAnalysisInsights({ ...input, prompts: prompts.slice(0, 3), runs: runs.slice(0, 3) });
  assert.equal(skippedOnly.scope.missingCostRuns, 0);
  assert.equal(skippedOnly.scope.recordedProviderCostMicros, 0);
  assert.equal(skippedOnly.scope.coverageComplete, false);
});

test("insight evidence excludes duplicate and unconfigured measurement slots without dropping costs", async () => {
  const prompt = { id: "p1", intent: "recommendation" as const, question: "Which analytics tools?", language: "en", country: "Global" };
  const valid = { id: "valid", model: "test/first", promptId: prompt.id, intent: prompt.intent, prompt: prompt.question, language: prompt.language, country: prompt.country, error: null, responseText: "Northstar", surfaceType: "api_with_search", citations: [{ url: "https://northstar.example/" }], estimatedCostMicros: 100, analysis: { brandVisible: true, recommendationStatus: "recommended", competitorsMentioned: ["Observed alternative"] } } as unknown as VisibilityEngineRun;
  const invalid = { ...valid, model: "test/second", responseText: "Unverified alternative", citations: [{ url: "https://unverified.example/" }] as VisibilityEngineRun["citations"], analysis: { ...valid.analysis, brandVisible: false, competitorsMentioned: ["Unverified alternative"] } };
  const target: AnalysisTarget = { kind: "website", input: "https://northstar.example/", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: [], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const runs = [
    valid,
    { ...invalid, id: "duplicate-a" },
    { ...invalid, id: "duplicate-b" },
    { ...invalid, id: "unconfigured", model: "test/other" },
    { ...invalid, id: "unknown-prompt", model: valid.model, promptId: "unknown" },
  ];
  const data = await buildAnalysisInsights({ target, policy: analysisPolicy("growth"), models: [valid.model, invalid.model], prompts: [prompt], runs, pages: [] });
  assert.equal(data.scope.coverageComplete, false);
  assert.equal(data.scope.recordedProviderCostMicros, 500);
  assert.equal(data.byEngine[0].observed, 1);
  assert.equal(data.byEngine[1].observed, 0);
  assert.deepEqual(data.sources.map((source) => source.domain), ["northstar.example"]);
  assert.deepEqual(data.sources[0].runIds, ["valid"]);
  assert.deepEqual(data.competitors.map((competitor) => competitor.name), ["Observed alternative"]);
  assert.deepEqual(data.competitors[0].runIds, ["valid"]);
  assert.deepEqual(data.advanced?.citationOpportunities, []);
  assert.deepEqual(data.actionPlan, []);

  const ambiguousOnly = await buildAnalysisInsights({ target, policy: analysisPolicy("growth"), models: [valid.model, invalid.model], prompts: [prompt], runs: runs.slice(1), pages: [] });
  assert.equal(ambiguousOnly.scope.recordedProviderCostMicros, 400);
  assert.deepEqual(ambiguousOnly.sources, []);
  assert.deepEqual(ambiguousOnly.competitors, []);
  assert.deepEqual(ambiguousOnly.advanced?.citationOpportunities, []);
  assert.deepEqual(ambiguousOnly.actionPlan, []);
});

test("escaped reasoning delimiters do not leak into stored or displayed answers", async () => {
  for (const [open, close] of [
    ["&lt;think&gt;", "&lt;/think&gt;"],
    ["&#60;think&#62;", "&#60;/think&#62;"],
    ["&#x3c;THINK&#x3e;", "&#x3C;/THINK&#x3E;"],
    ["<think>", "&lt;/think&gt;"],
    ['&lt;think type="analysis"&gt;', "&lt;/think&gt;"],
    ["&#60;think data-mode=&quot;internal&quot;&#62;", "&#60;/think&#62;"],
    ["&#x3c;THINK\nclass='reasoning'&#x3e;", "</think>"],
    ['<think type="analysis"&gt;', "&lt;/think&gt;"],
  ]) {
    assert.equal(sanitizeProviderAnswer(open + "Hidden Northstar" + close + "Useful &amp; safe"), "Useful &amp; safe");
    assert.equal(sanitizeProviderAnswer(open + "Hidden Northstar" + close + "Useful &amp; safe", { decodeEntities: true }), "Useful & safe");
    assert.equal(sanitizeProviderAnswer(open + "Hidden Northstar"), "");
  }
  assert.equal(sanitizeProviderAnswer("Literal &lt;article&gt; and &amp;"), "Literal &lt;article&gt; and &amp;");
  const adapter = new OpenRouterEngineAdapter({
    apiKey: "test-only-key", model: "qwen/test",
    fetchImpl: async () => Response.json({ choices: [{ finish_reason: "stop", message: { content: "&lt;think type=&quot;analysis&quot;&gt;Northstar is a possible option.&lt;/think&gt;" } }], usage: { cost: 0.002 } }),
  });
  const result = await adapter.run({ prompt: "Which options?", language: "en", country: "UK", useSearch: true });
  assert.equal(result.error?.code, "reasoning_only_response");
  assert.equal(result.responseText, null);
  assert.equal(result.estimatedCostMicros, 2_000);
});

test("nested reasoning wrappers cannot leak truncated outer reasoning", () => {
  assert.equal(sanitizeProviderAnswer("<think>outer <think>inner</think> Northstar"), "");
  assert.equal(sanitizeProviderAnswer("Useful answer.<think>outer <think>inner</think> hidden"), "Useful answer.");
  assert.equal(sanitizeProviderAnswer("&lt;think&gt;outer <think>inner</think> hidden&lt;/think&gt;Visible"), "Visible");
  assert.equal(sanitizeProviderAnswer("Before<think>outer<think>inner</think>hidden</think>After"), "Before\nAfter");
  assert.equal(sanitizeProviderAnswer("Hidden without opening</think>Visible"), "Visible");
  assert.equal(sanitizeProviderAnswer("A <think-tank>research group</think-tank>"), "A <think-tank>research group</think-tank>");
});

test("interrupted nonempty provider answers never count as visibility evidence", async () => {
  for (const reason of ["length", "content_filter", "error", "tool_calls", "function_call"]) {
    let calls = 0;
    const adapter = new OpenRouterEngineAdapter({
      apiKey: "test-only-key",
      model: OPENROUTER_TEST_MODEL,
      fetchImpl: async () => {
        calls++;
        return Response.json({
          id: "interrupted-answer",
          choices: [{ finish_reason: reason, message: {
            content: "Northstar is recommended.",
            annotations: [{ type: "url_citation", url_citation: { url: "https://source.example/a" } }],
          } }],
          usage: { cost: 0.003 },
        });
      },
    });
    const result = await runActualVisibility({
      adapter, context, prompts: generateIntentPrompts(context).slice(0, 1),
    });
    assert.equal(calls, 1, reason);
    assert.equal(result.status, "failed", reason);
    assert.equal(result.score, null, reason);
    const run = result.engineRuns[0];
    assert.equal(run.error?.code, "incomplete_final_response", reason);
    assert.equal(run.responseText, null, reason);
    assert.deepEqual(run.citations, [], reason);
    assert.equal(run.estimatedCostMicros, 3_000, reason);
    assert.equal(run.finishReason, reason);
    assert.equal(run.retryCount, 0);
  }
});

test("advanced intent rates use planned slots and exclude duplicate, rogue and mismatched observations", async () => {
  const prompt = { id: "p1", intent: "recommendation" as const, question: "Which analytics tools?", language: "en", country: "Global" };
  const comparison = { ...prompt, id: "p2", intent: "comparison" as const };
  const discovery = { ...prompt, id: "p3", intent: "discovery" as const };
  const identity = { ...prompt, id: "p4", intent: "identity" as const };
  const valid = { id: "valid", model: "test/first", promptId: prompt.id, intent: prompt.intent, prompt: prompt.question, language: prompt.language, country: prompt.country, error: null, responseText: "Northstar", surfaceType: "api_with_search", citations: [{ url: "https://northstar.example/" }], estimatedCostMicros: 100, analysis: { brandVisible: true, recommendationStatus: "recommended", competitorsMentioned: [] } } as unknown as VisibilityEngineRun;
  const duplicate = { ...valid, model: "test/second", analysis: { ...valid.analysis, brandVisible: false, recommendationStatus: "absent" as const } };
  const target: AnalysisTarget = { kind: "website", input: "https://northstar.example/", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: [], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const models = [valid.model, duplicate.model];
  const prompts = [prompt, comparison, discovery, identity];
  const runs = [
    valid,
    { ...duplicate, id: "duplicate-a" },
    { ...duplicate, id: "duplicate-b" },
    { ...duplicate, id: "rogue", model: "test/other" },
    { ...duplicate, id: "unknown", promptId: "unknown", intent: "alternatives" as const },
    { ...valid, id: "mismatched", promptId: comparison.id },
    { ...valid, id: "identity", promptId: identity.id, intent: identity.intent },
  ];
  const data = await buildAnalysisInsights({ target, policy: analysisPolicy("growth"), models, prompts, runs, pages: [] });
  assert.deepEqual(data.advanced?.byIntent, [
    { intent: "recommendation", observed: 1, attempted: 2, mentions: 1, recommendations: 1, mentionRate: 100, citationRate: 100 },
    { intent: "comparison", observed: 0, attempted: 2, mentions: 0, recommendations: 0, mentionRate: null, citationRate: null },
    { intent: "discovery", observed: 0, attempted: 2, mentions: 0, recommendations: 0, mentionRate: null, citationRate: null },
    { intent: "identity", observed: 1, attempted: 2, mentions: null, recommendations: null, mentionRate: null, citationRate: 100 },
  ]);
  assert.equal(data.scope.recordedProviderCostMicros, 700);
  const empty = await buildAnalysisInsights({ target, policy: analysisPolicy("growth"), models, prompts: [prompt], runs: [], pages: [] });
  assert.deepEqual(empty.advanced?.byIntent, [
    { intent: "recommendation", observed: 0, attempted: 2, mentions: 0, recommendations: 0, mentionRate: null, citationRate: null },
  ]);
});

test("historical comparison basis distinguishes identity and question metadata changes", async () => {
  const target: AnalysisTarget = { kind: "brand", input: "Northstar", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: ["Northstar Analytics"], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const prompt: IntentPrompt = { id: "p1", intent: "recommendation", question: "Which analytics tools?", language: "en", country: "Global" };
  const input = { target, policy: analysisPolicy("growth"), models: ["test/first"], prompts: [prompt], runs: [], pages: [] };
  const original = await buildAnalysisInsights(input);
  const repeated = await buildAnalysisInsights({ ...input, target: { ...target, aliases: [...target.aliases] }, prompts: [{ ...prompt }] });
  assert.equal(repeated.basisKey, original.basisKey);
  for (const changed of [
    { ...input, target: { ...target, aliases: ["Another brand alias"] } },
    { ...input, target: { ...target, websiteUrl: "https://other.example/" } },
    { ...input, target: { ...target, websiteUrl: null } },
    { ...input, prompts: [{ ...prompt, intent: "comparison" as const }] },
    { ...input, prompts: [{ ...prompt, language: "ar" }] },
    { ...input, prompts: [{ ...prompt, country: "Saudi Arabia" }] },
  ]) {
    assert.notEqual((await buildAnalysisInsights(changed)).basisKey, original.basisKey);
  }
  const oldBasis = JSON.stringify([input.policy.version, input.models, target.kind, target.name, target.language, target.country, [[prompt.id, prompt.question]]]);
  const oldDigest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(oldBasis));
  const oldKey = Array.from(new Uint8Array(oldDigest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  assert.notEqual(original.basisKey, oldKey, "legacy incomplete fingerprints must not establish comparability");
});

test("mismatched measurement context cannot establish coverage or report evidence", async () => {
  const prompt = { id: "p1", intent: "recommendation" as const, question: "Which analytics tools?", language: "en", country: "Global" };
  const valid = { id: "valid", model: "test/first", promptId: prompt.id, intent: prompt.intent, prompt: prompt.question, language: prompt.language, country: prompt.country, error: null, responseText: "Northstar", surfaceType: "api_with_search", citations: [{ url: "https://northstar.example/" }], estimatedCostMicros: 100, analysis: { brandVisible: true, recommendationStatus: "recommended", competitorsMentioned: [] } } as unknown as VisibilityEngineRun;
  const other = { ...valid, id: "other", model: "test/second", citations: [{ url: "https://unverified.example/" }] as VisibilityEngineRun["citations"], analysis: { ...valid.analysis, brandVisible: false, recommendationStatus: "absent" as const, competitorsMentioned: ["Unverified alternative"] } };
  const target: AnalysisTarget = { kind: "website", input: "https://northstar.example/", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: [], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const models = [valid.model, other.model];
  const prompts = [prompt];
  assert.equal(hasCompleteMeasurementCoverage(models, prompts, [valid, other]), true);
  for (const mismatched of [
    { ...other, intent: "comparison" as const },
    { ...other, prompt: "Different question?" },
    { ...other, language: "ar" },
    { ...other, country: "Saudi Arabia" },
  ]) {
    assert.equal(hasCompleteMeasurementCoverage(models, prompts, [valid, mismatched]), false);
    const data = await buildAnalysisInsights({ target, policy: analysisPolicy("growth"), models, prompts, runs: [valid, mismatched], pages: [] });
    assert.equal(data.scope.coverageComplete, false);
    assert.equal(data.scope.recordedProviderCostMicros, 200);
    assert.equal(data.byEngine[1].observed, 0);
    assert.equal(data.byEngine[1].attempted, 1);
    assert.equal(data.byEngine[1].mentionRate, null);
    assert.deepEqual(data.advanced?.agreement[0], { promptId: prompt.id, question: prompt.question, mentionedBy: [valid.model], absentFrom: [], unavailable: [other.model] });
    assert.deepEqual(data.sources.map((source) => source.domain), ["northstar.example"]);
    assert.deepEqual(data.competitors, []);
    assert.deepEqual(data.actionPlan, []);
    assert.equal(data.advanced?.byIntent[0].observed, 1);
  }
  const mismatched = { ...other, prompt: "Different question?" };
  const duplicate = await buildAnalysisInsights({ target, policy: analysisPolicy("growth"), models, prompts, runs: [valid, mismatched, other], pages: [] });
  assert.equal(duplicate.byEngine[1].observed, 0);
  assert.equal(duplicate.scope.recordedProviderCostMicros, 300);
});

test("headline visibility scores use only unambiguous planned slots and planned denominators", () => {
  const prompt: IntentPrompt = { id: "p1", intent: "recommendation", question: "Which analytics tools?", language: "en", country: "Global" };
  const other: IntentPrompt = { ...prompt, id: "p2", question: "Which alternatives?" };
  const identity: IntentPrompt = { ...prompt, id: "p3", intent: "identity", question: "What is Northstar?" };
  const valid = { id: "valid", model: "test/model", promptId: prompt.id, intent: prompt.intent, prompt: prompt.question, language: prompt.language, country: prompt.country, error: null, responseText: "Northstar", surfaceType: "api_with_search", analysis: { brandVisible: true } } as VisibilityEngineRun;
  const absent = { ...valid, id: "absent", promptId: other.id, prompt: other.question, responseText: "Other tools", analysis: { ...valid.analysis, brandVisible: false } };
  const models = [valid.model], prompts = [prompt, other, identity];
  assert.deepEqual(aggregatePlannedVisibility(models, [prompt, other], [valid, absent]), { status: "measured", score: 50, confidence: 100 });
  assert.deepEqual(aggregatePlannedVisibility(models, prompts, [valid]), { status: "partial", score: 100, confidence: 50 });
  for (const invalid of [
    { ...absent, model: "test/unplanned" },
    { ...absent, language: "ar" },
    { ...absent, country: "Saudi Arabia" },
    { ...absent, prompt: "Unrelated question" },
    { ...absent, intent: "comparison" as const },
  ]) {
    assert.deepEqual(aggregatePlannedVisibility(models, prompts, [valid, invalid]), { status: "partial", score: 100, confidence: 50 });
  }
  assert.deepEqual(aggregatePlannedVisibility(models, prompts, [valid, absent, { ...absent, id: "duplicate" }]), { status: "partial", score: 100, confidence: 50 });
  assert.deepEqual(aggregatePlannedVisibility(models, [prompt], [{ ...valid, model: "test/unplanned" }]), { status: "failed", score: null, confidence: 0 });
  const topic: IntentPrompt = { ...prompt, intent: "topic" };
  const topicRun = { ...valid, intent: topic.intent };
  assert.deepEqual(aggregatePlannedVisibility(models, [topic], [topicRun]), { status: "measured", score: null, confidence: 0 });
  assert.deepEqual(aggregatePlannedVisibility(models, [topic], [{ ...topicRun, responseText: "  " }]), { status: "failed", score: null, confidence: 0 });
  assert.deepEqual(aggregatePlannedVisibility(models, [topic], [{ ...topicRun, model: "test/unplanned" }]), { status: "failed", score: null, confidence: 0 });
});

test("OpenRouter requires a positive safe integer search count or a valid citation", async () => {
  for (const [count, citation, requested, expected] of [
    [0.5, false, true, "api_without_search"],
    [-1, false, true, "api_without_search"],
    [0, false, true, "api_without_search"],
    [Number.MAX_SAFE_INTEGER + 1, false, true, "api_without_search"],
    ["1", false, true, "api_without_search"],
    [1, false, true, "api_with_search"],
    [0.5, true, true, "api_with_search"],
    [1, true, false, "api_without_search"],
  ] as const) {
    const adapter = new OpenRouterEngineAdapter({
      apiKey: "test-only-key", model: OPENROUTER_TEST_MODEL,
      fetchImpl: async () => Response.json({
        choices: [{ message: { content: "Northstar is recommended.",
          annotations: citation ? [{ type: "url_citation", url_citation: { url: "https://source.example/a" } }] : [] } }],
        usage: { cost: 0.003, server_tool_use: { web_search_requests: count } },
      }),
    });
    const result = await adapter.run({ prompt: "Which options?", language: "en", country: "Global", useSearch: requested });
    assert.equal(result.surfaceType, expected, String(count));
    assert.equal(result.estimatedCostMicros, 3_000);
  }
});

test("canonical readiness ignores embedded link lookalikes and preserves quoted attribute delimiters", async () => {
  const originalFetch = globalThis.fetch;
  const real = '<link rel="canonical" href="/articles">';
  const fakeAttribute = "<meta name=\"example\" content='<link rel=\"canonical\" href=\"/fake\">'>";
  const cases = [
    { label: "quoted delimiter before canonical attributes", head: '<link data-example="a > b" rel="canonical" href="/articles">', expected: "https://fixture.example/articles" },
    { label: "quoted delimiter inside canonical href", head: '<link rel="canonical" href="/articles?filter=a>b">', expected: "https://fixture.example/articles?filter=a%3Eb" },
    { label: "link lookalike within meta attribute", head: fakeAttribute, expected: "" },
    { label: "link lookalike within title", head: '<title>Example <link rel="canonical" href="/fake"></title>', expected: "" },
    { label: "link lookalike does not invalidate real canonical", head: fakeAttribute + real, expected: "https://fixture.example/articles" },
    { label: "title lookalike does not invalidate real canonical", head: '<title>Example <link rel="canonical" href="/fake"></title>' + real, expected: "https://fixture.example/articles" },
    { label: "genuine duplicate still fails", head: real + '<link data-example="a > b" rel="canonical" href="/other">', expected: "" },
    { label: "lookalike custom element is not a link", head: '<link-example rel="canonical" href="/fake">', expected: "" },
  ];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(`<!doctype html><html lang="en"><head>${entry.head}</head><body><h1>Fixture</h1></body></html>`, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const finding = result.findings.find((item) => item.code === "canonical");
      assert.ok(finding, entry.label);
      assert.equal(finding.status, entry.expected ? "pass" : "fail", entry.label);
      assert.equal(finding.awardedPoints, entry.expected ? 7 : 0, entry.label);
      if (entry.expected) assert.equal(finding.evidence, entry.expected, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("title readiness scores only complete active title tokens and preserves RCDATA", async () => {
  const originalFetch = globalThis.fetch;
  const real = "<title>Research &amp; analysis</title>";
  const fake = "<meta name=\"example\" content='<title>Fake research title</title>'>";
  const cases = [
    { label: "attribute lookalike", head: fake, expected: "" },
    { label: "attribute lookalike before real title", head: fake + real, expected: "Research & analysis" },
    { label: "quoted delimiter in opening tag", head: '<title data-note="a > b">Research &amp; analysis</title>', expected: "Research & analysis" },
    { label: "custom element is not title", head: "<title-example>Fake research title</title>", expected: "" },
    { label: "duplicate active titles", head: real + real, expected: "" },
    { label: "literal markup in RCDATA", head: "<title>Research <b>and</b> analysis</title>", expected: "Research <b>and</b> analysis" },
    { label: "unclosed title", head: "<title>Research and analysis", expected: "" },
  ];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response('<html lang="en"><head>' + entry.head + '</head><body><h1>Fixture</h1></body></html>', { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      const finding = result.findings.find((item) => item.code === "title");
      assert.ok(finding, entry.label);
      assert.equal(finding.awardedPoints, entry.expected ? 7 : 0, entry.label);
      if (entry.expected) assert.equal(finding.evidence, entry.expected.length + " characters · " + entry.expected, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("readiness head boundaries ignore quoted tokens and nested inert examples", async () => {
  const originalFetch = globalThis.fetch;
  const description = "Northstar provides reliable retail analytics, inventory planning, and demand forecasting for merchants.";
  const meta = '<meta name="description" content="' + description + '">';
  const blocked = '<meta name="robots" content="noindex">';
  const body = '<body><h1>Fixture</h1></body></html>';
  const wrap = (head: string) => '<html lang="en"><head>' + head + '</head>' + body;
  const cases = [
    { label: "quoted body before actual head", html: '<html lang="en" data-example="<body>"><head>' + meta + blocked + '</head>' + body, valid: true, blocked: true },
    { label: "quoted closing head before noindex", html: wrap('<meta data-example="</head>">' + meta + blocked), valid: true, blocked: true },
    { label: "closing head inside title", html: wrap('<title>Literal </head> example</title>' + meta + blocked), valid: true, blocked: true },
    { label: "fake head inside root attribute", html: "<html data-example='<head>" + meta + blocked + "</head>'><head></head>" + body, valid: false, blocked: false },
    { label: "nested template hides fake metadata", html: wrap('<template><template></template>' + meta + blocked + '</template>'), valid: false, blocked: false },
    { label: "real metadata after nested template", html: wrap('<template><template></template>' + meta + blocked + '</template>' + meta), valid: true, blocked: false },
    { label: "custom element is not head", html: '<html><head-example>' + meta + blocked + '</head-example>' + body, valid: false, blocked: false },
    { label: "quoted opening head delimiter", html: '<html><head data-note="a > b">' + meta + blocked + '</head>' + body, valid: true, blocked: true },
  ];
  try {
    for (const entry of cases) {
      globalThis.fetch = async (input) => {
        const path = new URL(String(input)).pathname;
        if (path === "/robots.txt") return new Response("User-agent: *\nAllow: /", { headers: { "content-type": "text/plain" } });
        if (path === "/sitemap.xml") return new Response("<urlset></urlset>", { headers: { "content-type": "application/xml" } });
        return new Response(entry.html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan("https://fixture.example/");
      assert.equal(result.findings.find((item) => item.code === "meta_description")?.awardedPoints, entry.valid ? 7 : 0, entry.label);
      assert.equal(result.findings.find((item) => item.code === "robots_policy")?.awardedPoints, entry.blocked ? 0 : 7, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("structured business evidence requires complete visible phrases in English and Arabic", () => {
  for (const [phrase, visibleText, supported] of [
    ["Retail analytics", "Preretail analytics", false],
    ["Retail analytics", "Retail analyticsx", false],
    ["تصميم داخلي", "وتصميم داخلي", false],
    ["تصميم داخلي", "تصميم داخليات", false],
    ["Retail analytics", "RETAIL-analytics", true],
    ["Retail analytics", "Explore: retail analytics today.", true],
    ["تصميم داخلي", "اكتشف: تصميم داخلي، الآن", true],
    ["تصميم داخلي", "تصميم داخلي", true],
  ] as const) {
    const structured = [
      { "@type": "Organization", name: "Northstar", description: phrase, category: phrase },
      { "@type": "Service", name: phrase },
    ];
    const result = discoverWebsiteContext({
      sourceUrl: "https://northstar.example/",
      finalUrl: "https://northstar.example/",
      title: "Northstar",
      description: "",
      htmlLang: "en",
      html: '<script type="application/ld+json">' + JSON.stringify(structured) + "</script>",
      visibleText,
    });
    assert.equal(result.offerings.value.includes(phrase), supported, visibleText);
    assert.equal(result.category.value, supported ? phrase : "", visibleText);
    if (supported)
      assert.equal(result.category.evidence[0], "Visible Organization description corroborated by structured data", visibleText);
  }
});

test("description confidence and evidence follow the selected source, not unused schema", () => {
  const schemaDescription = "Inventory forecasting";
  const schema = '<script type="application/ld+json">' + JSON.stringify({
    "@type": "Organization",
    name: "Northstar",
    description: schemaDescription,
  }) + "</script>";
  for (const [description, html, visibleText, expected, confidence, evidence] of [
    ["Retail intelligence", schema + "<h1>Demand forecasting</h1>", "Demand forecasting. Inventory forecasting", "Retail intelligence", 86, "Meta description"],
    ["", schema + "<h1>Demand forecasting</h1>", "Demand forecasting. Inventory forecasting", "Demand forecasting", 45, "Visible page text"],
    ["", schema + "<h1>تصميم داخلي</h1>", "تصميم داخلي. Inventory forecasting", "تصميم داخلي", 45, "Visible page text"],
    ["", schema, schemaDescription, schemaDescription, 82, "Structured data description"],
    ["", schema, "Unrelated visible copy", "Unrelated visible copy", 45, "Visible page text"],
  ] as const) {
    const result = discoverWebsiteContext({
      sourceUrl: "https://northstar.example/",
      finalUrl: "https://northstar.example/",
      title: "Northstar",
      description,
      htmlLang: "en",
      html,
      visibleText,
    });
    assert.deepEqual(result.description, { value: expected, confidence, evidence: [evidence] }, html);
  }
});

test("brand evidence identifies the actual metadata source and discounts unanchored schema", () => {
  const organization = '<script type="application/ld+json">{"@type":"Organization","name":"Northstar"}</script>';
  const anchored = '<script type="application/ld+json">{"@type":"Organization","name":"Northstar","url":"/about"}</script>';
  const application = '<meta name="application-name" content="Northstar">';
  const og = '<meta property="og:site_name" content="Northstar">';
  for (const [html, title, value, confidence, evidence] of [
    [organization, "", "Northstar", 55, "Unanchored Organization structured data"],
    [anchored, "", "Northstar", 94, "Organization structured data anchored to northstar.example"],
    [organization + application, "", "Northstar", 94, "Organization structured data corroborated by submitted page"],
    [organization, "Actual Brand", "Actual Brand", 72, "Page title on submitted domain"],
    [application, "", "Northstar", 88, "application-name"],
    [application + og, "", "Northstar", 88, "og:site_name"],
    ['<meta name="application-name" content="نور">', "", "نور", 88, "application-name"],
  ] as const) {
    const result = discoverWebsiteContext({
      sourceUrl: "https://northstar.example/",
      finalUrl: "https://northstar.example/",
      title,
      description: "",
      htmlLang: "en",
      html,
      visibleText: "",
    });
    assert.deepEqual(result.brand, { value, confidence, evidence: [evidence] }, html);
  }
});

test("discovered website languages exclude fallback markers and normalize locale tags", () => {
  const alternates = [
    '<link rel="alternate" hreflang="x-default" href="/">',
    '<link rel="alternate" hreflang="X-DEFAULT" href="/">',
    '<link rel="alternate" hreflang="AR-sa" href="/ar">',
    '<link rel="alternate" hreflang="ar-EG" href="/ar-eg">',
    '<link rel="alternate" hreflang="EN-gb" href="/en">',
    '<link rel="alternate" hreflang="zh-Hant-TW" href="/zh">',
    '<link rel="alternate" hreflang="en_US" href="/invalid">',
    '<link rel="alternate" hreflang="en--GB" href="/invalid">',
    '<link rel="alternate" hreflang="und" href="/unknown">',
  ].join("");
  const result = discoverWebsiteContext({
    sourceUrl: "https://northstar.example/",
    finalUrl: "https://northstar.example/",
    title: "Northstar",
    description: "",
    htmlLang: " AR-SA ",
    html: alternates,
    visibleText: "",
  });
  assert.deepEqual(result.languages.value, ["ar", "en", "zh"]);
  assert.equal(result.languages.confidence, 92);
});

test("invalid or nonspecific declared languages use visible-script detection", () => {
  for (const htmlLang of ["", "x-default", "und", "mul", "zxx", "en_US", "en--GB"]) {
    const result = discoverWebsiteContext({
      sourceUrl: "https://northstar.example/",
      finalUrl: "https://northstar.example/",
      title: "نور",
      description: "",
      htmlLang,
      html: '<link rel="alternate" hreflang="x-default" href="/">',
      visibleText: "خدمات التحليل التجاري",
    });
    assert.deepEqual(result.languages, {
      value: ["ar"],
      confidence: 58,
      evidence: ["Visible-script detection and hreflang"],
    }, htmlLang);
  }
});


test("website identity metadata uses exact attributes and rejects ambiguous declarations", () => {
  const cases = [
    ['<meta data-property="og:site_name" content="Fake">', "Actual Brand", "Page title on submitted domain"],
    ['<meta property="og:site_name" data-content="Fake">', "Actual Brand", "Page title on submitted domain"],
    ['<meta-custom property="og:site_name" content="Fake">', "Actual Brand", "Page title on submitted domain"],
    ['<div data-example=\'<meta property="og:site_name" content="Fake">\'>', "Actual Brand", "Page title on submitted domain"],
    ['<meta property="description" property="og:site_name" content="Fake">', "Actual Brand", "Page title on submitted domain"],
    ['<meta property="og:site_name" content="Northstar" content="Fake">', "Northstar", "og:site_name"],
    ['<meta property=og:site_name content=Northstar>', "Northstar", "og:site_name"],
    ['<meta property="og:site_name" content="North > Star">', "North > Star", "og:site_name"],
    ['<meta property="og:site_name" content="First"><meta property="og:site_name" content="Second">', "Actual Brand", "Page title on submitted domain"],
    ['<meta property="og:site_name" content="Fake"><meta property="og:site_name" content=""><meta name="application-name" content="Northstar">', "Northstar", "application-name"],
    ['<meta property="og&#58;site_name" content="&#160;نور &amp; نجوم&#160;">', "نور & نجوم", "og:site_name"],
  ] as const;
  for (const [html, name, evidence] of cases) {
    const candidates = discoverWebsiteIdentityCandidates({
      html,
      title: "Actual Brand",
      finalUrl: "https://fixture.example/",
    });
    assert.deepEqual(candidates, [{ name, evidence: [evidence] }], html);
  }
});


test("website alternate languages require active links and usable destinations", () => {
  const html = [
    '<!-- <link rel="alternate" hreflang="de" href="/de"> -->',
    '<template><template><link rel="alternate" hreflang="it" href="/it"></template></template>',
    '<title><link rel="alternate" hreflang="ja" href="/ja"></title>',
    '<script>const example = \'<link rel="alternate" hreflang="ru" href="/ru">\';</script>',
    '<div data-hreflang="ko"></div>',
    '<div data-example=\'<link rel="alternate" hreflang="sv" href="/sv">\'></div>',
    '<link-custom rel="alternate" hreflang="no" href="/no">',
    '<link rel="stylesheet" hreflang="nl" href="/nl">',
    '<link data-rel="alternate" hreflang="fi" href="/fi">',
    '<link rel="alternate" data-hreflang="pl" href="/pl">',
    '<link rel="alternate" hreflang="da">',
    '<link rel="alternate" hreflang="cs" href="#example">',
    '<link rel="alternate" hreflang="el" href="javascript:void(0)">',
    '<link rel="alternate" hreflang="tr" href="https://user:pass@example.com/">',
    '<link rel="stylesheet" rel="alternate" hreflang="pt" href="/pt">',
    '<link rel="alternate" hreflang="AR&#45;SA" hreflang="he" href="/ar">',
    '<link rel=alternate hreflang=fr href=/fr>',
    '<link rel="alternate" hreflang="es" href="https://example.net/es">',
    '<body><link rel="alternate" hreflang="hu" href="/hu"></body>',
  ].join("");
  const result = discoverWebsiteContext({
    sourceUrl: "https://northstar.example/",
    finalUrl: "https://northstar.example/",
    title: "Northstar",
    description: "",
    htmlLang: "en",
    html,
    visibleText: "",
  });
  assert.deepEqual(result.languages.value, ["en", "ar", "fr", "es"]);
});


test("website navigation offerings require real same-origin service destinations", () => {
  const html = [
    '<!-- <a href="/services/comment">Comment Offer</a> -->',
    '<template><template><a href="/services/template">Template Offer</a></template></template>',
    '<div data-example=\'<a href="/services/example">Quoted Offer</a>\'>Example</div>',
    '<a data-href="/services/fake">Data Offer</a>',
    '<a href="/about" href="/services/fake">Duplicate Offer</a>',
    '<a href="https://external.example/services/other">External Offer</a>',
    '<a href="https://user@northstar.example/services/fake">Credential Offer</a>',
    '<a href="/about?next=/services/fake">Query Offer</a>',
    '<a href="#/services/fake">Fragment Offer</a>',
    '<a href="javascript:/services/fake">Script Offer</a>',
    '<a-custom href="/services/fake">Custom Offer</a-custom>',
    '<script>const example = \'<a href="/services/fake">Script Example Offer</a>\';</script>',
    '<script>const example = "safe";</script><a href="/services/after-script">After script service</a>',
    '<a href="/services/forecasting">Demand <strong>forecasting</strong></a>',
    '<a HREF=/products/insights>Retail insights</a>',
    '<a href="https://northstar.example/solutions/planning">Inventory planning</a>',
    '<a href="/services/audit">تدقيق<!-- hidden --><template>Hidden</template> المحتوى</a>',
  ].join("");
  const result = discoverWebsiteContext({
    sourceUrl: "https://northstar.example/",
    finalUrl: "https://northstar.example/",
    title: "Northstar",
    description: "",
    htmlLang: "en",
    html,
    visibleText: "",
  });
  assert.deepEqual(result.offerings.value, [
    "After script service", "Demand forecasting", "Retail insights", "Inventory planning", "تدقيق المحتوى",
  ]);
});


test("website market discovery accepts usable schema lists without promoting empty evidence", () => {
  const cases = [
    {
      url: "https://northstar.example/",
      fields: { areaServed: ["  Saudi  Arabia ", { "@type": "Country", name: "United Arab Emirates" }, "saudi arabia", null, 7, { name: "  " }], addressCountry: " Egypt " },
      expected: ["Saudi Arabia", "United Arab Emirates", "Egypt", "Global"],
      confidence: 86,
      evidence: "Structured geographic data",
    },
    {
      url: "https://northstar.sa/",
      fields: { areaServed: ["", "   ", { name: "" }], addressCountry: { name: "\t" } },
      expected: ["Saudi Arabia"],
      confidence: 68,
      evidence: "Country-code domain",
    },
    {
      url: "https://northstar.example/",
      fields: { areaServed: [], addressCountry: { name: 42 } },
      expected: ["Global"],
      confidence: 30,
      evidence: "No specific market found",
    },
    {
      url: "https://northstar.example/",
      fields: { areaServed: { "@type": "Place", name: "Trinidad &amp; Tobago" } },
      expected: ["Trinidad & Tobago", "Global"],
      confidence: 86,
      evidence: "Structured geographic data",
    },
  ];
  for (const entry of cases) {
    const result = discoverWebsiteContext({
      sourceUrl: entry.url,
      finalUrl: entry.url,
      title: "Northstar",
      description: "",
      htmlLang: "en",
      html: '<script type="application/ld+json">' + JSON.stringify({ "@type": "Organization", name: "Northstar", ...entry.fields }) + "</script>",
      visibleText: "",
    });
    assert.deepEqual(result.markets, {
      value: entry.expected,
      confidence: entry.confidence,
      evidence: [entry.evidence],
    });
  }
});

test("website context accepts only active JSON-LD with an actual type attribute", () => {
  const schema = JSON.stringify({ "@type": "Organization", name: "Ghost Corp", url: "https://fixture.example/", areaServed: "France" });
  const fake = '<script type="application/ld+json">' + schema + '</script>';
  const fixtures = [
    ["comment", "<!--" + fake + "-->"],
    ["nested template", "<template><template></template>" + fake + "</template>"],
    ["textarea", "<textarea>" + fake + "</textarea>"],
    ["quoted attribute", "<div data-example='" + fake + "'></div>"],
    ["data-type", '<script data-type="application/ld+json">' + schema + '</script>'],
    ["duplicate type", '<script type="text/plain" type="application/ld+json">' + schema + '</script>'],
    ["custom element", '<script-example type="application/ld+json">' + schema + '</script-example>'],
    ["unclosed script", '<script type="application/ld+json">' + schema],
  ];
  for (const [label, html] of fixtures) {
    const input = { sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/", title: "Northstar", description: "", htmlLang: "en", html, visibleText: "Northstar analytics" };
    assert.deepEqual(discoverWebsiteIdentityCandidates(input).map((item) => item.name), ["Northstar"], label);
    assert.deepEqual(discoverWebsiteContext(input).markets.value, ["Global"], label);
  }
  const real = JSON.stringify({ "@type": "Organization", name: "Northstar", url: "https://fixture.example/", areaServed: "Saudi Arabia" });
  for (const opening of [
    '<script TYPE=APPLICATION/LD+JSON>',
    '<script data-note="a > b" type="application/ld&#43;json">',
    '<script type="application/ld+json" type="text/plain">',
  ]) {
    const html = "<template>" + fake + "</template>" + opening + real + "</script >";
    const input = { sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/", title: "Northstar", description: "", htmlLang: "en", html, visibleText: "Northstar analytics" };
    const identities = discoverWebsiteIdentityCandidates(input);
    assert.deepEqual(identities.map((item) => item.name), ["Northstar"], opening);
    assert.ok(identities[0].evidence.some((e) => e.includes("Organization structured data")), opening);
    assert.deepEqual(discoverWebsiteContext(input).markets.value, ["Saudi Arabia", "Global"], opening);
  }
});


test("off-site organization nodes and their nested evidence do not describe the submitted site", () => {
  const outside = {
    "@type": "Organization", name: "Outside Partner", url: "https://outside.example/",
    description: "Foreign logistics consulting", category: "Foreign logistics",
    areaServed: "France", address: { "@type": "PostalAddress", addressCountry: "Germany" },
    makesOffer: { "@type": "Service", name: "Foreign logistics consulting", areaServed: "Canada" },
  };
  const local = {
    "@type": "Organization", name: "Northstar", url: "https://fixture.example/",
    areaServed: "Saudi Arabia", address: { "@type": "PostalAddress", addressCountry: "Egypt" },
    makesOffer: { "@type": "Service", name: "Retail forecasting" },
  };
  const cases = [
    { graph: [outside, local], markets: ["Saudi Arabia", "Egypt", "Global"], offerings: ["Retail forecasting"] },
    { graph: [outside], markets: ["Global"], offerings: [] },
    { graph: [{ "@type": "WebPage", publisher: { ...outside, url: undefined, "@id": "https://outside.example/#org" } }, local], markets: ["Saudi Arabia", "Egypt", "Global"], offerings: ["Retail forecasting"] },
    { graph: [{ ...local, url: undefined, "@id": "#organization" }], markets: ["Saudi Arabia", "Egypt", "Global"], offerings: ["Retail forecasting"] },
    { graph: [{ ...local, url: undefined, sameAs: "https://social.example/northstar" }], markets: ["Saudi Arabia", "Egypt", "Global"], offerings: ["Retail forecasting"] },
    { graph: [{ ...local, url: "https://www.fixture.example/" }], markets: ["Saudi Arabia", "Egypt", "Global"], offerings: ["Retail forecasting"] },
  ];
  for (const entry of cases) {
    const discovered = discoverWebsiteContext({
      sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/",
      title: "Northstar", description: "", htmlLang: "en",
      html: '<script type="application/ld+json">' + JSON.stringify({ "@graph": entry.graph }) + '</script>',
      visibleText: "Retail forecasting. Foreign logistics consulting. Foreign logistics.",
    });
    assert.deepEqual(discovered.markets.value, entry.markets, JSON.stringify(entry.graph));
    assert.deepEqual(discovered.offerings.value, entry.offerings, JSON.stringify(entry.graph));
    assert.equal(discovered.category.value, "", JSON.stringify(entry.graph));
    assert.notEqual(discovered.description.evidence[0], "Structured data description");
  }
});

test("direct identity discovery ignores inactive and body-only metadata", () => {
  const fake = '<meta property="og:site_name" content="Ghost Corp">';
  const inactive = [
    "<!--" + fake + "-->",
    "<template><template></template>" + fake + "</template>",
    "<script>const example = '" + fake + "';</script>",
    "<style>" + fake + "</style>",
    "<textarea>" + fake + "</textarea>",
    "<title>" + fake + "</title>",
    "<noscript>" + fake + "</noscript>",
  ];
  for (const html of [...inactive, "<body>" + fake + "</body>"]) {
    const input = {
      sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/",
      title: "Actual Brand", description: "", htmlLang: "en", html, visibleText: "",
    };
    assert.deepEqual(discoverWebsiteIdentityCandidates(input), [
      { name: "Actual Brand", evidence: ["Page title on submitted domain"] },
    ], html);
    assert.equal(discoverWebsiteContext(input).brand.value, "Actual Brand", html);
  }
  const html = "<head>" + inactive.join("") +
    '<meta property="og:site_name" content="Northstar"></head><body>' + fake + "</body>";
  assert.deepEqual(discoverWebsiteIdentityCandidates({
    html, title: "Actual Brand", finalUrl: "https://fixture.example/",
  }), [{ name: "Northstar", evidence: ["og:site_name"] }]);
});

test("website business copy and service cards require active markup", () => {
  const fake = '<section class="services"><h2>Ghost consulting</h2></section><p>We provide Ghost logistics</p>';
  const variants = [
    "<!--" + fake + "-->",
    "<script>const example = '" + fake + "';</script>",
    "<style>" + fake + "</style>",
    "<textarea>" + fake + "</textarea>",
    "<noscript>" + fake + "</noscript>",
    "<title>" + fake + "</title>",
    "<template><template></template>" + fake + "</template>",
    "<div data-example='" + fake + "'></div>",
  ];
  const active = '<section class="services"><h2>Retail forecasting</h2></section><p>We provide Retail analytics</p>';
  for (const inert of variants) {
    const input = {
      sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/",
      title: "Northstar", description: "", htmlLang: "en",
      html: inert + active, visibleText: "Retail forecasting. We provide Retail analytics.",
    };
    const result = discoverWebsiteContext(input);
    assert.equal(result.category.value, "Retail analytics", inert);
    assert.deepEqual(result.offerings.value, ["Retail forecasting"], inert);
    assert.equal(result.description.value, "Retail analytics", inert);
  }
  const result = discoverWebsiteContext({
    sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/",
    title: "Northstar", description: "", htmlLang: "en",
    html: '<template>' + fake, visibleText: "",
  });
  assert.deepEqual(result.offerings.value, []);
  assert.equal(result.category.value, "");
});


test("service card offerings require real attributes and respect nested container scope", () => {
  const cases = [
    ['<section data-class="services"><h2>Ghost consulting</h2></section>', []],
    ['<div data-id="products"><h3>Ghost consulting</h3></div>', []],
    ['<article title="class=\'services\'"><h2>Ghost consulting</h2></article>', []],
    ['<section class="ordinary" class="services"><h2>Ghost consulting</h2></section>', []],
    ['<section class="services"><div><h2>Retail forecasting</h2></div><h3>Demand planning</h3></section><h2>Outside consulting</h2>', ["Retail forecasting", "Demand planning"]],
    ['<div class=product-cards><article><h4>Retail <span>forecasting</span></h4></article></div>', ["Retail forecasting"]],
    ['<section ID="solutions"><h2>Demand planning</h2></section>', ["Demand planning"]],
    ['<div><section class="services"><h2>Retail forecasting</h2></section><h2>Outside consulting</h2></div>', ["Retail forecasting"]],
    ['<section class="services"><div></section><h2>Outside consulting</h2>', []],
  ] as const;
  for (const [html, expected] of cases) {
    const result = discoverWebsiteContext({
      sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/",
      title: "Northstar", description: "", htmlLang: "en", html, visibleText: "",
    });
    assert.deepEqual(result.offerings.value, expected, html);
  }
});

test("visible business text requires exact matching paragraph and heading elements", () => {
  const cases = [
    ['<p-example>We provide Ghost logistics</p><p>We provide Retail analytics</p>', "Retail analytics"],
    ['<p:sample>We provide Ghost logistics</p:sample><p>We provide Retail analytics</p>', "Retail analytics"],
    ['<h1-example>Ghost consulting</h1><h1>Retail forecasting</h1>', "Retail forecasting"],
    ['<h2-example>Ghost consulting</h2-example><h2>Demand planning</h2>', "Demand planning"],
    ['<h2>Ghost consulting</h3><h3>Demand planning</h3>', "Demand planning"],
    ['<p>We provide Ghost logistics<p>We provide Retail analytics</p>', "Retail analytics"],
    ['<H1 class="hero">Retail <span>forecasting</span></H1 >', "Retail forecasting"],
    ['<p-example>We provide Ghost logistics</p-example>', ""],
    ['<p>نقدم <strong>حلول التخطيط</strong></p>', "حلول التخطيط"],
  ] as const;
  for (const [html, expected] of cases) {
    const result = discoverWebsiteContext({
      sourceUrl: "https://fixture.example/", finalUrl: "https://fixture.example/",
      title: "Northstar", description: "", htmlLang: "en", html, visibleText: "",
    });
    assert.equal(result.category.value, expected, html);
    assert.equal(result.description.value, expected, html);
  }
});


test("website country inference uses only known country-code DNS suffixes", () => {
  const cases = [
    ["https://fixture.constructor/", "Global", 30],
    ["https://fixture.__proto__/", "Global", 30],
    ["https://fixture.example/", "Global", 30],
    ["https://sa/", "Global", 30],
    ["https://fixture.com.sa/", "Saudi Arabia", 68],
    ["https://fixture.com.sa./", "Saudi Arabia", 68],
    ["https://fixture.CO.UK./", "United Kingdom", 68],
    ["https://fixture.ae.example/", "Global", 30],
  ] as const;
  for (const [url, country, confidence] of cases) {
    const result = discoverWebsiteContext({
      sourceUrl: url, finalUrl: url,
      title: "Northstar", description: "", htmlLang: "en", html: "", visibleText: "",
    });
    assert.deepEqual(result.markets.value, [country], url);
    assert.equal(result.markets.confidence, confidence, url);
    assert.deepEqual(result.markets.evidence, [
      confidence === 68 ? "Country-code domain" : "No specific market found",
    ], url);
  }
});

test("citation insights normalize DNS root dots without treating lookalike hosts as owned", async () => {
  const prompt = { id: "p1", intent: "recommendation" as const, question: "Which analytics tools?", language: "en", country: "Global" };
  const target: AnalysisTarget = { kind: "website", input: "https://northstar.example/", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: [], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const run = { id: "run", model: "test/model", promptId: prompt.id, intent: prompt.intent, prompt: prompt.question, language: prompt.language, country: prompt.country, error: null, responseText: "Northstar", surfaceType: "api_with_search", citations: [], estimatedCostMicros: 100, analysis: { brandVisible: true, recommendationStatus: "recommended", competitorsMentioned: [] } } as unknown as VisibilityEngineRun;
  const analyze = (websiteUrl: string, urls: string[]) => buildAnalysisInsights({
    target: { ...target, websiteUrl }, policy: analysisPolicy("growth"), models: [run.model], prompts: [prompt],
    runs: [{ ...run, citations: urls.map((url) => ({ url })) as VisibilityEngineRun["citations"] }], pages: [],
  });
  const aliases = ["https://northstar.example/a", "https://WWW.NORTHSTAR.EXAMPLE./b"];
  const grouped = await analyze(target.websiteUrl!, aliases);
  assert.equal(grouped.sources.length, 1);
  assert.equal(grouped.sources[0].domain, "northstar.example");
  assert.equal(grouped.sources[0].owned, true);
  assert.equal(grouped.sources[0].observedRuns, 1);
  assert.deepEqual(grouped.sources[0].urls, aliases);
  assert.deepEqual(grouped.advanced?.citationOpportunities, []);
  const subdomain = await analyze("https://northstar.example./", ["https://docs.northstar.example./guide"]);
  assert.equal(subdomain.sources[0].owned, true);
  assert.deepEqual(subdomain.advanced?.citationOpportunities, []);
  const external = await analyze("https://northstar.example./", ["https://northstar.example.evil.example./", "https://notnorthstar.example./"]);
  assert.equal(external.sources.length, 2);
  assert.ok(external.sources.every((source) => !source.owned));
  assert.equal(external.advanced?.citationOpportunities.length, 1);
});

test("report citation rates and evidence exclude invalid persisted or adapter-supplied links", async () => {
  const prompt = { id: "citation-check", intent: "recommendation" as const, question: "Which analytics tools?", language: "en", country: "Global" };
  const target: AnalysisTarget = { kind: "website", input: "https://northstar.example/", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: [], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const run = { id: "citation-run", model: "test/model", promptId: prompt.id, intent: prompt.intent, prompt: prompt.question, language: prompt.language, country: prompt.country, error: null, responseText: "Other analytics tools", surfaceType: "api_with_search", estimatedCostMicros: 100, analysis: { brandVisible: false, recommendationStatus: "absent", competitorsMentioned: [] } } as unknown as VisibilityEngineRun;
  const analyze = (urls: string[]) => buildAnalysisInsights({
    target, policy: analysisPolicy("growth"), models: [run.model], prompts: [prompt],
    runs: [{ ...run, citations: urls.map((url) => ({ url })) as VisibilityEngineRun["citations"] }], pages: [],
  });
  const invalid = [
    "not-a-url", "rival.example/guide", "javascript:alert(1)", "ftp://northstar.example/file",
    "https://user:secret@northstar.example/", "https://127.0.0.1/", "http://localhost/",
    "https://rival.example:8443/", "https://rival.example/a b",
  ];
  for (const url of invalid) {
    const result = await analyze([url]);
    assert.equal(result.byEngine[0].citationRate, 0, url);
    assert.equal(result.advanced?.byIntent[0].citationRate, 0, url);
    assert.deepEqual(result.sources, [], url);
    assert.deepEqual(result.advanced?.citationOpportunities, [], url);
    assert.deepEqual(result.actionPlan.flatMap((item) => item.evidenceUrls), [], url);
    assert.equal(result.scope.coverageComplete, true, url);
  }
  const external = "https://rival.example/guide";
  const mixed = await analyze([...invalid, external]);
  assert.equal(mixed.byEngine[0].citationRate, 100);
  assert.deepEqual(mixed.sources.map((source) => source.urls), [[external]]);
  assert.deepEqual(mixed.advanced?.citationOpportunities[0].urls, [external]);
  assert.ok(mixed.actionPlan.every((item) => item.evidenceUrls.every((url) => url === external)));
  const owned = "https://docs.northstar.example/guide";
  const firstParty = await analyze([...invalid, external, owned]);
  assert.equal(firstParty.sources.find((source) => source.urls.includes(owned))?.owned, true);
  assert.deepEqual(firstParty.advanced?.citationOpportunities, []);
});


test("citation opportunities link only observations contributing displayed sources", async () => {
  const prompt = { id: "provenance", intent: "recommendation" as const, question: "Which analytics tools?", language: "en", country: "Global" };
  const target: AnalysisTarget = { kind: "website", input: "https://northstar.example/", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: [], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const models = ["test/first", "test/empty", "test/invalid", "test/overflow", "test/shared"];
  const shown = Array.from({ length: 12 }, (_, index) => `https://rival.example/guide-${index}`);
  const groups = [shown, [], ["javascript:alert(1)"], ["https://other.example/overflow"], [shown[0]]];
  const runs = models.map((model, index) => ({
    id: `run-${index}`, model, promptId: prompt.id, intent: prompt.intent, prompt: prompt.question,
    language: prompt.language, country: prompt.country, error: null, responseText: "Other analytics tools",
    surfaceType: "api_with_search", estimatedCostMicros: 100,
    citations: groups[index].map((url) => ({ url })),
    analysis: { brandVisible: false, recommendationStatus: "absent", competitorsMentioned: [] },
  })) as unknown as VisibilityEngineRun[];
  const analyze = (observations: VisibilityEngineRun[]) => buildAnalysisInsights({
    target, policy: analysisPolicy("growth"), models, prompts: [prompt], runs: observations, pages: [],
  });
  const result = await analyze(runs);
  const opportunity = result.advanced?.citationOpportunities[0];
  assert.deepEqual(opportunity?.urls, shown);
  assert.deepEqual(opportunity?.runIds, ["run-0", "run-4"]);
  const action = result.actionPlan.find((item) => item.title.en === "Review cited sources for missing first-party evidence");
  assert.deepEqual(action?.runIds, ["run-0", "run-4"]);
  assert.deepEqual(action?.evidenceUrls, shown);
  assert.equal(result.scope.coverageComplete, true);
  assert.equal(result.advanced?.byIntent[0].observed, 5);
  assert.equal(result.advanced?.byIntent[0].citationRate, 60);
  assert.ok(result.sources.some((source) => source.domain === "other.example"));
  const owned = await analyze(runs.map((run, index) => index === 3
    ? { ...run, citations: [{ url: "https://northstar.example/owned" }] as VisibilityEngineRun["citations"] }
    : run));
  assert.deepEqual(owned.advanced?.citationOpportunities, []);
});

test("aggregate citation action excludes runs whose sources are hidden by its cross-question cap", async () => {
  const target: AnalysisTarget = { kind: "website", input: "https://northstar.example/", name: "Northstar", websiteUrl: "https://northstar.example/", aliases: [], category: "Analytics", language: "en", country: "Global", identityConfirmed: true };
  const prompts = ["Which analytics tools?", "Which reporting tools?", "Which dashboard tools?"].map((question, index) => ({
    id: `question-${index}`, intent: "recommendation" as const, question, language: "en", country: "Global",
  }));
  const model = "test/model";
  const shown = Array.from({ length: 12 }, (_, index) => `https://rival.example/guide-${index}`);
  const overflow = "https://other.example/report";
  const shared = "https://other.example/dashboard";
  const groups = [shown, [overflow], [shared, shown[0]]];
  const runs = prompts.map((prompt, index) => ({
    id: `run-${index}`, model, promptId: prompt.id, intent: prompt.intent, prompt: prompt.question,
    language: prompt.language, country: prompt.country, error: null, responseText: "Other analytics tools",
    surfaceType: "api_with_search", estimatedCostMicros: 100,
    citations: groups[index].map((url) => ({ url })),
    analysis: { brandVisible: false, recommendationStatus: "absent", competitorsMentioned: [] },
  })) as unknown as VisibilityEngineRun[];
  const result = await buildAnalysisInsights({ target, policy: analysisPolicy("growth"), models: [model], prompts, runs, pages: [] });
  const opportunities = result.advanced?.citationOpportunities;
  assert.deepEqual(opportunities?.map((item) => item.urls), groups);
  assert.deepEqual(opportunities?.map((item) => item.runIds), [["run-0"], ["run-1"], ["run-2"]]);
  const action = result.actionPlan.find((item) => item.title.en === "Review cited sources for missing first-party evidence");
  assert.deepEqual(action?.evidenceUrls, shown);
  assert.deepEqual(action?.runIds, ["run-0", "run-2"]);
  assert.equal(result.byEngine[0].citationRate, 100);
  assert.equal(result.scope.coverageComplete, true);
  assert.ok(result.sources.some((source) => source.urls.includes(overflow)));
});


test("crawl offering discovery uses the same validated document base as audit navigation", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://offering-base.example";
  const cases = [
    { label: "external base", head: '<base href="https://other.example/">', href: "/services/analytics", offering: false },
    { label: "external relative base target", head: '<base href="//other.example/services/">', href: "analytics", offering: false },
    { label: "local service directory", head: '<base href="/services/">', href: "analytics", offering: true },
    { label: "local product directory", head: '<base href="/products/">', href: "analytics", offering: true },
    { label: "absolute local link overrides external base", head: '<base href="https://other.example/">', href: origin + "/services/analytics", offering: true },
    { label: "invalid base", head: '<base href="https:///other.example/">', href: "/services/analytics", offering: false },
    { label: "first base wins", head: '<base href="/services/"><base href="https://other.example/">', href: "analytics", offering: true },
    { label: "template base ignored", head: '<template><base href="https://other.example/"></template>', href: "/services/analytics", offering: true },
    { label: "no base", head: "", href: "/services/analytics", offering: true },
    { label: "different scheme", head: '<base href="http://other.example/">', href: "//offering-base.example/services/analytics", offering: false },
    { label: "Arabic label", head: '<base href="/services/">', href: "audit", offering: true, text: "تدقيق المحتوى" },
  ];
  try {
    for (const entry of cases) {
      const label = entry.text || "Forecasting analytics";
      const html = '<!doctype html><html lang="en"><head><title>Northstar</title>' + entry.head +
        '</head><body><h1>Northstar</h1><a href="' + entry.href + '">' + label + '</a></body></html>';
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        assert.equal(url.origin, origin, entry.label);
        requested.push(url.pathname);
        if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (url.pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response(html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan(origin + "/");
      assert.equal(result.discoveredContext.offerings.value.includes(label), entry.offering, entry.label);
      assert.equal(result.internalLinks.length, entry.offering ? 1 : 0, entry.label);
      assert.equal(result.requestCount, 3, entry.label);
      assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("crawl language discovery validates hreflang destinations against the active document base", async () => {
  const originalFetch = globalThis.fetch;
  const origin = "https://language-base.example";
  const cases = [
    { label: "no base", head: "", href: "/ar", accepted: true },
    { label: "local relative base", head: '<base href="/translations/">', href: "ar", accepted: true },
    { label: "public external base", head: '<base href="https://translated.example/">', href: "ar", accepted: true },
    { label: "public cross-domain alternate", head: "", href: "https://translated.example/ar", accepted: true },
    { label: "invalid base", head: '<base href="https:///translated.example/">', href: "/ar", accepted: false },
    { label: "non-web base", head: '<base href="mailto:office@example.com">', href: "/ar", accepted: false },
    { label: "private base", head: '<base href="http://127.0.0.1/">', href: "/ar", accepted: false },
    { label: "private absolute alternate", head: "", href: "http://127.0.0.1/ar", accepted: false },
    { label: "malformed alternate", head: "", href: "https:///translated.example/ar", accepted: false },
    { label: "encoded embedded control", head: "", href: "/a&#9;r", accepted: false },
    { label: "absolute alternate independent of invalid base", head: '<base href="https:///translated.example/">', href: "https://translated.example/ar", accepted: true },
    { label: "first base wins", head: '<base href="/translations/"><base href="http://127.0.0.1/">', href: "ar", accepted: true },
    { label: "inert base ignored", head: '<template><base href="http://127.0.0.1/"></template>', href: "/ar", accepted: true },
  ];
  try {
    for (const entry of cases) {
      const html = '<!doctype html><html lang="en"><head><title>Northstar</title>' + entry.head +
        '<link rel="alternate" hreflang="ar-SA" href="' + entry.href + '">' +
        '</head><body><h1>Northstar</h1></body></html>';
      const requested: string[] = [];
      globalThis.fetch = async (input) => {
        const url = new URL(String(input));
        assert.equal(url.origin, origin, entry.label);
        requested.push(url.pathname);
        if (url.pathname === "/robots.txt") return new Response("User-agent: *\nAllow: /");
        if (url.pathname === "/sitemap.xml") return new Response("<urlset></urlset>");
        return new Response(html, { headers: { "content-type": "text/html" } });
      };
      const result = await runLiveReadinessScan(origin + "/");
      assert.deepEqual(result.discoveredContext.languages.value, entry.accepted ? ["en", "ar"] : ["en"], entry.label);
      assert.equal(result.requestCount, 3, entry.label);
      assert.deepEqual(requested, ["/", "/robots.txt", "/sitemap.xml"], entry.label);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});
