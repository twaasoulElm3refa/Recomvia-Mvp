import assert from "node:assert/strict";
import test from "node:test";
import { attachAnalysisTarget, completeScan, createRunningScan, failScan, getLatestScanSummaryForUser, getScanForUser, listDashboardScansForUser, listScansForUser, storeDiscovery, type StoredScan } from "../db/product";
import { GET, POST } from "../app/api/scans/route";
import { recordEngineCost, recordPageCrawl, saveInsights, scheduleMonitoring } from "../db/analysis";
import { analysisPolicy } from "../lib/analysis-policy";
import type { AnalysisInsights } from "../lib/analysis-insights";
import { createFixture, state, userA, userB } from "./target-runtime-fixture";

type ApiBody = {
  scan: StoredScan;
  cached: boolean;
  scanId: string;
  status: string;
  candidates?: Array<{ name: string }>;
};
const readBody = (response: Response) => response.json() as Promise<ApiBody>;

const url = "https://profiles.example/ada";
const candidate = {
  kind: "person",
  name: "Ada Example",
  description: "Public researcher",
  category: "Retail analytics",
  aliases: [],
  country: "Global",
  websiteUrl: null,
  sources: [url],
};
function engineReply(content: string, cited = true, model = "test/model") {
  return new Response(
    JSON.stringify({
      id: crypto.randomUUID(),
      model,
      choices: [
        {
          message: {
            content,
            annotations: cited
              ? [
                  {
                    type: "url_citation",
                    url_citation: { url, title: "Profile" },
                  },
                ]
              : [],
          },
        },
      ],
      usage: {
        prompt_tokens: 10,
        completion_tokens: 10,
        total_tokens: 20,
        cost: 0.001,
        server_tool_use: { web_search_requests: 1 },
      },
    }),
    { headers: { "Content-Type": "application/json" } },
  );
}
function request(body: unknown) {
  return new Request("https://recomvia.test/api/scans", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: "https://recomvia.test",
    },
    body: JSON.stringify(body),
  });
}

test("migration keeps old scans, findings, fixes and costs and permits scans without a site", () => {
  const db = createFixture(true);
  assert.equal(
    db.prepare("SELECT readiness_score FROM scans WHERE id='legacy-scan'").get()
      ?.readiness_score,
    81,
  );
  assert.equal(db.prepare("SELECT COUNT(*) n FROM scan_findings").get()?.n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM fixes").get()?.n, 1);
  assert.equal(
    db.prepare("SELECT cost_micros FROM cost_ledger").get()?.cost_micros,
    100,
  );
  assert.equal(db.prepare("SELECT COUNT(*) n FROM engine_runs").get()?.n, 1);
  assert.equal(
    db.prepare("SELECT COUNT(*) n FROM visibility_evidence").get()?.n,
    1,
  );
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  const siteColumn = db
    .prepare("PRAGMA table_info(scans)")
    .all()
    .find((row) => row.name === "site_id");
  assert.equal(siteColumn?.notnull, 0);
  db.close();
});

test("authenticated API: entity discovery, topic mode, isolation, confirmation, caching and quotas", async (t) => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let handler: (request: Record<string, unknown>) => Response = () =>
    engineReply("Sample");
  globalThis.fetch = async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    const response = handler(body);
    const data = await response.json() as Record<string, unknown>;
    return Response.json({ ...data, model: body.model });
  };
  try {
    await t.test("malformed target kinds are rejected before any scan or provider use", async () => {
      const db = createFixture();
      calls = 0;
      try {
        for (const kind of [["auto"], ["person"], ["brand"], ["topic"], ["website"], [["topic"]]]) {
          const res = await POST(request({ input: "Ada Example", kind }));
          assert.equal(res.status, 400);
          assert.equal((await res.json() as { code: string }).code, "invalid_input");
        }
        assert.equal(calls, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM scans").get()?.n, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM cost_ledger").get()?.n, 0);
      } finally {
        db.close();
      }
    });
    await t.test("invalid explicit scan languages cannot start measurements or consume quota", async () => {
      const db = createFixture();
      calls = 0;
      try {
        for (const language of [null, "", "fr", "AR", "ar-SA", " en", ["ar"], { locale: "ar" }, true, 1]) {
          for (const input of ["Ada Example", "موضوع عربي"]) {
            const res = await POST(request({ input, kind: "topic", language }));
            assert.equal(res.status, 400, JSON.stringify(language));
            assert.deepEqual(await res.json(), {
              code: "invalid_input", error: "Enter a public URL, name, brand or topic.",
            });
            assert.equal(res.headers.get("Cache-Control"), "no-store");
            assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
          }
        }
        assert.equal(calls, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM scans").get()?.n, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM cost_ledger").get()?.n, 0);
      } finally {
        db.close();
      }
    });
    await t.test("invisible control characters in target or clarification cannot consume quota", async () => {
      const db = createFixture();
      calls = 0;
      try {
        for (const control of ["\u0000", "\u000a", "\u0085", "\u061c", "\u200e", "\u200f", "\u2028", "\u202e", "\u2066", "\u2069"]) {
          for (const field of ["input", "context"]) {
            const payload = { input: "Ada Example", kind: "person", [field]: "Ada" + control + " Example" };
            const res = await POST(request(payload));
            assert.equal(res.status, 400, JSON.stringify(payload));
            assert.equal((await res.json() as { code: string }).code, "invalid_input");
          }
        }
        assert.equal(calls, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM scans").get()?.n, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM cost_ledger").get()?.n, 0);
      } finally {
        db.close();
      }
    });
    await t.test("conflicting target selectors cannot start a scan or consume quota", async () => {
      const db = createFixture();
      calls = 0;
      try {
        for (const payload of [
          { input: "https://first.example/", url: "https://second.example/" },
          { input: "https://first.example/", url: null },
          { input: null, url: "https://first.example/" },
          { input: "https://first.example/", url: ["https://first.example/"] },
          ...["person", "brand", "topic"].flatMap((kind) => [
            { url: "https://first.example/", kind },
            { input: "https://first.example/", url: "https://first.example/", kind },
          ]),
        ]) {
          const res = await POST(request(payload));
          assert.equal(res.status, 400, JSON.stringify(payload));
          assert.equal((await res.json() as { code: string }).code, "invalid_input");
        }
        assert.equal(calls, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM scans").get()?.n, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM cost_ledger").get()?.n, 0);
      } finally {
        db.close();
      }
    });
    await t.test(
      "resolved person has no fake website or technical score and all costs are stored",
      async () => {
        const db = createFixture();
        calls = 0;
        handler = (body) => {
          const prompt = String(
            (body.messages as { content: string }[])[1].content,
          );
          return engineReply(
            prompt.includes("INPUT_DATA:")
              ? JSON.stringify({ status: "resolved", candidates: [candidate] })
              : prompt.startsWith("What do you know")
                ? "<think>The user wants an identity lookup.</think>Ada Example is a public researcher."
                : "Other Researcher is listed.",
          );
        };
        const res = await POST(
          request({ input: "Ada Example", kind: "person" }),
        );
        assert.equal(res.status, 201);
        const body = await readBody(res);
        assert.equal(body.scan.target!.kind, "person");
        assert.equal(body.scan.siteId, null);
        assert.equal(body.scan.readinessScore, null);
        assert.deepEqual(body.scan.categoryScores, {});
        assert.equal(body.scan.actualVisibilityScore, 0);
        assert.equal(body.scan.engineRuns.length, 12);
        assert.equal(
          db.prepare("SELECT COUNT(*) n FROM engine_runs WHERE response_text LIKE '%think%'").get()?.n,
          0,
        );
        assert.equal(
          db.prepare("SELECT COUNT(*) n FROM engine_runs WHERE intent != 'identity'").get()?.n,
          10,
        );
        assert.equal(
          db.prepare("SELECT COUNT(*) n FROM engine_runs WHERE citations_json LIKE '%profiles.example%'").get()?.n,
          12,
        );
        assert.equal(calls, 13);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM sites").get()?.n, 0);
        assert.equal(
          db.prepare("SELECT SUM(cost_micros) total FROM cost_ledger").get()
            ?.total,
          13000,
        );
        const again = await POST(
          request({ input: "Ada Example", kind: "person" }),
        );
        assert.equal((await readBody(again)).cached, true);
        assert.equal(calls, 13);
        db.close();
      },
    );
    await t.test(
      "namesake choice is server-stored, owner-scoped, and cannot run twice",
      async () => {
        const db = createFixture();
        calls = 0;
        handler = (body) =>
          engineReply(
            String(
              (body.messages as { content: string }[])[1].content,
            ).includes("INPUT_DATA:")
              ? JSON.stringify({
                  status: "ambiguous",
                  candidates: [
                    candidate,
                    { ...candidate, name: "Ada Example II" },
                  ],
                })
              : "Other Researcher is listed.",
          );
        const initial = await POST(request({ input: "Ada", kind: "person" }));
        const body = await readBody(initial);
        assert.equal(initial.status, 202);
        assert.equal(calls, 1);
        state.user = userB;
        assert.equal(
          (
            await GET(
              new Request(
                `https://recomvia.test/api/scans?scan=${body.scanId}`,
              ),
            )
          ).status,
          404,
        );
        assert.equal(
          (
            await POST(
              request({ scanId: body.scanId, candidateId: "candidate_1" }),
            )
          ).status,
          409,
        );
        state.user = userA;
        assert.equal(
          (
            await GET(
              new Request(
                `https://recomvia.test/api/scans?scan=${body.scanId}`,
              ),
            )
          ).status,
          200,
        );
        assert.equal(
          (await POST(request({ scanId: body.scanId, candidateId: "forged" })))
            .status,
          409,
        );
        const confirmed = await POST(
          request({
            scanId: body.scanId,
            candidateId: "candidate_2",
            name: "forged name",
          }),
        );
        assert.equal(confirmed.status, 201);
        const scan = (await readBody(confirmed)).scan;
        assert.equal(scan.target!.name, "Ada Example II");
        assert.equal(scan.target!.identityConfirmed, true);
        assert.equal(
          (
            await POST(
              request({ scanId: body.scanId, candidateId: "candidate_2" }),
            )
          ).status,
          409,
        );
        assert.equal(calls, 13);
        db.close();
      },
    );
    await t.test("expired confirmation cannot trigger paid calls", async () => {
      const db = createFixture();
      calls = 0;
      handler = () =>
        engineReply(
          JSON.stringify({ status: "ambiguous", candidates: [candidate] }),
        );
      const initial = await readBody(await POST(request({ input: "Ada" })));
      db.prepare(
        "UPDATE scans SET created_at=datetime('now','-2 hours') WHERE id=?",
      ).run(initial.scanId);
      const res = await POST(
        request({ scanId: initial.scanId, candidateId: "candidate_1" }),
      );
      assert.equal(res.status, 409);
      assert.equal(calls, 1);
      db.close();
    });
    await t.test(
      "topic stores sources with no personal score and requires no website",
      async () => {
        const db = createFixture();
        calls = 0;
        handler = () =>
          engineReply("1. Example Institute — a research source.");
        const result = await POST(
          request({ input: "Retail analytics", kind: "topic" }),
        );
        const body = await readBody(result);
        assert.equal(result.status, 201);
        assert.equal(calls, 12);
        assert.equal(body.scan.actualVisibilityScore, null);
        assert.equal(body.scan.readinessScore, null);
        assert.equal(body.scan.target!.kind, "topic");
        assert.equal(body.scan.actualVisibilityStatus, "measured");
        assert.equal(body.scan.engineRuns[0].citations[0].url, url);
        db.close();
      },
    );
    await t.test(
      "insufficient identity evidence asks for clarification without inventing a score",
      async () => {
        const db = createFixture();
        calls = 0;
        handler = () =>
          engineReply(
            JSON.stringify({ status: "resolved", candidates: [candidate] }),
            false,
          );
        const res = await POST(
          request({ input: "Ada Example", kind: "person" }),
        );
        assert.equal(res.status, 202);
        assert.equal((await readBody(res)).status, "needs_clarification");
        assert.equal(calls, 1);
        assert.equal(
          db.prepare("SELECT COUNT(*) n FROM engine_runs").get()?.n,
          0,
        );
        db.close();
      },
    );
    await t.test(
      "no paid calls before authentication or engine configuration",
      async () => {
        const db = createFixture();
        calls = 0;
        state.user = null;
        assert.equal(
          (await POST(request({ input: "Topic", kind: "topic" }))).status,
          401,
        );
        state.user = userA;
        delete state.env.OPENROUTER_API_KEY;
        assert.equal(
          (await POST(request({ input: "Topic", kind: "topic" }))).status,
          503,
        );
        assert.equal(calls, 0);
        assert.equal(db.prepare("SELECT COUNT(*) n FROM scans").get()?.n, 0);
        db.close();
      },
    );
    await t.test(
      "free URL-only requests remain supported with an unconfigured engine",
      async () => {
        const db = createFixture(false, false);
        delete state.env.OPENROUTER_API_KEY;
        globalThis.fetch = async (remote) => {
          const address = String(remote);
          return new Response(
            address.endsWith("robots.txt")
              ? "User-agent: *\nAllow: /"
              : address.includes("sitemap")
                ? '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>'
                : '<html lang="en"><head><title>Example</title><meta name="description" content="Research services"></head><body><h1>Research</h1><p>Useful content.</p></body></html>',
            {
              headers: {
                "Content-Type": address.includes("sitemap")
                  ? "application/xml"
                  : "text/html",
              },
            },
          );
        };
        const res = await POST(request({ url: "https://example.com" }));
        const data = await readBody(res);
        assert.equal(res.status, 201);
        assert.equal(typeof data.scan.readinessScore, "number");
        assert.equal(data.scan.actualVisibilityStatus, "not_configured");
        assert.equal(data.scan.target!.kind, "website");
        db.close();
        globalThis.fetch = async (_url, init) => {
          calls++;
          const body = JSON.parse(String(init?.body));
    const response = handler(body);
    const data = await response.json() as Record<string, unknown>;
    return Response.json({ ...data, model: body.model });
        };
      },
    );
    await t.test(
      "URL visibility prompts use visible business context instead of SearchAction",
      async () => {
        const db = createFixture();
        let providerCalls = 0;
        globalThis.fetch = async (remote, init) => {
          const address = String(remote);
          if (address.includes("openrouter.ai")) {
            providerCalls++;
            return engineReply("A search-evidenced answer.", true, JSON.parse(String(init?.body)).model);
          }
          return new Response(
            address.endsWith("robots.txt")
              ? "User-agent: *\nAllow: /"
              : address.includes("sitemap")
                ? '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>'
                : `<html lang="en"><head>
                    <title>Northstar | Retail analytics</title>
                    <meta name="description" content="Northstar provides retail analytics and inventory planning services.">
                    <script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"Northstar","url":"https://northstar.example/","potentialAction":{"@type":"SearchAction","target":"https://northstar.example/?s={search_term_string}"}}</script>
                  </head><body><h1>Retail analytics for modern stores</h1><p>We provide retail analytics and demand forecasting for modern retailers.</p><a href="/services/inventory-planning">Inventory planning</a></body></html>`,
            {
              headers: {
                "Content-Type": address.includes("sitemap")
                  ? "application/xml"
                  : address.endsWith("robots.txt")
                    ? "text/plain"
                    : "text/html",
              },
            },
          );
        };
        const res = await POST(
          request({ url: "https://northstar.example" }),
        );
        const data = await readBody(res);
        assert.equal(res.status, 201);
        assert.equal(providerCalls, 12);
        assert.equal(data.scan.engineRuns.length, 12);
        assert.ok(data.scan.target?.category);
        assert.ok(
          data.scan.engineRuns
            .filter((run) => run.intent !== "identity")
            .every((run) => !run.prompt.includes("SearchAction")),
        );
        assert.equal(
          db.prepare("SELECT COUNT(*) n FROM engine_runs WHERE prompt LIKE '%SearchAction%'").get()?.n,
          0,
        );
        assert.equal(
          db.prepare("SELECT category FROM scan_contexts").get()?.category,
          "retail analytics and demand forecasting for modern retailers",
        );
        db.close();
        globalThis.fetch = async (_url, init) => {
          calls++;
          const body = JSON.parse(String(init?.body));
    const response = handler(body);
    const data = await response.json() as Record<string, unknown>;
    return Response.json({ ...data, model: body.model });
        };
      },
    );
    await t.test(
      "conflicting website identity evidence requires confirmation and remains anchored to the URL",
      async () => {
        const previousFetch = globalThis.fetch;
        const types = [
          'type="application/ld+json"',
          'TYPE=APPLICATION/LD+JSON',
          'type="application/ld&#43;json"',
        ];
        try {
          for (const type of types) {
            const db = createFixture();
            let providerCalls = 0;
            try {
              globalThis.fetch = async (remote) => {
                const address = String(remote);
                if (address.includes("openrouter.ai")) {
                  providerCalls++;
                  throw new Error("Identity confirmation must precede provider calls");
                }
                return new Response(
                  address.endsWith("robots.txt")
                    ? "User-agent: *\nAllow: /"
                    : address.includes("sitemap")
                      ? '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>'
                      : `<html lang="en"><head><title>First Identity</title><meta property="og:site_name" content="Second Identity"></head><body>
                          <script ${type}>{"@type":"Organization","name":"First Identity","url":"https://same.example/about"}</script>
                          <h1>Research services</h1></body></html>`,
                  {
                    headers: {
                      "Content-Type": address.includes("sitemap")
                        ? "application/xml"
                        : address.endsWith("robots.txt")
                          ? "text/plain"
                          : "text/html",
                    },
                  },
                );
              };
              const res = await POST(request({ url: "https://same.example" }));
              const data = await readBody(res);
              assert.equal(res.status, 202, type + ": " + JSON.stringify(data));
              assert.equal(data.status, "needs_confirmation", type);
              assert.deepEqual(data.candidates?.map((item) => item.name), [
                "First Identity",
                "Second Identity",
              ], type);
              assert.equal(
                db.prepare("SELECT status FROM scans").get()?.status,
                "awaiting_identity",
              );
              assert.equal(db.prepare("SELECT COUNT(*) n FROM engine_runs").get()?.n, 0);
              assert.equal(providerCalls, 0, type);
            } finally {
              db.close();
            }
          }
        } finally {
          globalThis.fetch = previousFetch;
        }
      },
    );
    await t.test(
      "quota is reserved atomically before a fifth monthly Essential scan calls a provider",
      async () => {
        const db = createFixture();
        calls = 0;
        handler = () => engineReply("A cited topic answer.");
        for (let i = 0; i < 4; i++)
          assert.equal(
            (await POST(request({ input: "Same topic", kind: "topic", context: `Run ${i}` })))
              .status,
            201,
          );
        const res = await POST(
          request({ input: "Same topic", kind: "topic", context: "Run 6" }),
        );
        assert.equal(res.status, 429);
        assert.equal(calls, 48);
        db.close();
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});


test("scan reads never expose site or target metadata from another organization", async () => {
  const db = createFixture(true);
  try {
    db.exec(`
      INSERT INTO sites (id,organization_id,host,normalized_url,display_name)
        VALUES ('own-site','org-target-test-a','own.example.test','https://own.example.test','Own site');
      INSERT INTO analysis_targets (id,organization_id,target_key,kind,input,display_name)
        VALUES ('own-target','org-target-test-a','own-key','website','Own input','Own target'),
               ('foreign-target','legacy-org','foreign-key','brand','Foreign input','Foreign private target');
      INSERT INTO scans (id,organization_id,site_id,target_id,requested_by_user_id,methodology_version,language,country,source_url,cache_key,readiness_score,status)
        VALUES ('own-scan','org-target-test-a','own-site','own-target','${userA.userId}','readiness-v0.1','en','Global','https://own.example.test','own-cache',80,'completed');
    `);
    const own = await getScanForUser(userA.userId, "own-scan");
    assert.equal(own?.displayName, "Own target");
    assert.equal(own?.host, "own.example.test");
    assert.equal(own?.siteId, "own-site");
    assert.equal((await getLatestScanSummaryForUser(userA.userId))?.target?.name, "Own target");
    assert.equal((await listDashboardScansForUser(userA.userId))[0]?.displayName, "Own target");

    // The individual foreign keys permit mismatched organization references.
    // Simulate a corrupt historical row without changing any real database.
    db.exec("UPDATE scans SET site_id='legacy-site', target_id='foreign-target' WHERE id='own-scan'");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    const full = await getScanForUser(userA.userId, "own-scan");
    assert.ok(full);
    assert.equal(full.siteId, null);
    assert.equal(full.host, null);
    assert.equal(full.displayName, "");
    const summaries = [
      await getLatestScanSummaryForUser(userA.userId),
      (await listDashboardScansForUser(userA.userId))[0],
      (await listScansForUser(userA.userId))[0],
    ];
    for (const summary of summaries) {
      assert.ok(summary);
      assert.equal(summary.id, "own-scan");
      assert.equal(summary.displayName, "");
      assert.equal(summary.target, null);
    }
    assert.equal(await getScanForUser(userA.userId, "legacy-scan"), null);

    // A valid same-organization site remains visible when the target is invalid.
    db.exec("UPDATE scans SET site_id='own-site' WHERE id='own-scan'");
    assert.equal((await getScanForUser(userA.userId, "own-scan"))?.displayName, "Own site");
    assert.equal((await listDashboardScansForUser(userA.userId))[0]?.displayName, "Own site");
    assert.equal((await listDashboardScansForUser(userA.userId))[0]?.target, null);
  } finally {
    db.close();
  }
});

test("scan reservation rejects missing and foreign sites before consuming slots or quota", async () => {
  const db = createFixture(true);
  try {
    const input = {
      workspace: { ...userA, organizationId: "org-target-test-a" },
      sourceUrl: "https://own.example.test",
      language: "en",
      country: "Global",
      cacheKey: "reservation-test",
      methodologyVersion: "readiness-v0.1",
      scanKind: "website",
    };
    for (const siteId of ["legacy-site", "missing-site"]) {
      await assert.rejects(createRunningScan({ ...input, siteId }), /scan_site_unavailable/);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM subscription_projects WHERE organization_id=?").get(input.workspace.organizationId)?.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM scans WHERE organization_id=?").get(input.workspace.organizationId)?.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM scans WHERE id='legacy-scan'").get()?.n, 1);

    db.exec("INSERT INTO sites (id,organization_id,host,normalized_url,display_name) VALUES ('own-site','org-target-test-a','own.example.test','https://own.example.test','Own site')");
    const id = await createRunningScan({ ...input, siteId: "own-site" });
    assert.equal(db.prepare("SELECT site_id FROM scans WHERE id=?").get(id)?.site_id, "own-site");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM subscription_projects WHERE organization_id=?").get(input.workspace.organizationId)?.n, 1);
  } finally {
    db.close();
  }
});

test("scan reservation still permits an intentionally site-less analysis", async () => {
  const db = createFixture();
  try {
    const id = await createRunningScan({
      workspace: { ...userA, organizationId: "org-target-test-a" },
      siteId: null,
      sourceUrl: "Ada Example",
      language: "en",
      country: "Global",
      cacheKey: "site-less-reservation-test",
      methodologyVersion: "readiness-v0.1",
      scanKind: "entity",
    });
    const row = db.prepare("SELECT site_id FROM scans WHERE id=?").get(id);
    assert.ok(row);
    assert.equal(row.site_id, null);
  } finally {
    db.close();
  }
});

test("target attachment rejects foreign and missing scans without creating targets", async () => {
  const db = createFixture(true);
  try {
    const workspace = { ...userA, organizationId: "org-target-test-a" };
    const request = { kind: "topic" as const, input: "Market research", context: "", language: "en" as const, websiteUrl: null };
    const target = { kind: "topic" as const, input: request.input, name: request.input, websiteUrl: null,
      aliases: [], category: "Research", language: "en", country: "Global", identityConfirmed: false };
    const before = db.prepare("SELECT target_id, target_input_json FROM scans WHERE id='legacy-scan'").get();
    for (const scanId of ["legacy-scan", "missing-scan"]) {
      await assert.rejects(attachAnalysisTarget(workspace, scanId, target, request, "topic:research"), /scan_target_unavailable/);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM analysis_targets WHERE organization_id=?").get(workspace.organizationId)?.n, 0);
    assert.deepEqual(db.prepare("SELECT target_id, target_input_json FROM scans WHERE id='legacy-scan'").get(), before);

    const scanId = await createRunningScan({
      workspace, siteId: null, sourceUrl: request.input, language: "en", country: "Global",
      cacheKey: "attachment-test", methodologyVersion: "readiness-v0.1", scanKind: "entity",
    });
    await attachAnalysisTarget(workspace, scanId, target, request, "topic:research");
    const first = db.prepare("SELECT target_id, target_input_json FROM scans WHERE id=?").get(scanId);
    assert.ok(first?.target_id);
    assert.equal(first.target_input_json, JSON.stringify({ request, target }));
    await attachAnalysisTarget(workspace, scanId, target, request, "topic:research");
    assert.deepEqual(db.prepare("SELECT target_id, target_input_json FROM scans WHERE id=?").get(scanId), first);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM analysis_targets WHERE organization_id=?").get(workspace.organizationId)?.n, 1);
    // A delayed or duplicate worker cannot mutate saved or paused analyses.
    const other = { ...target, name: "Different target" };
    for (const status of ["completed", "failed", "awaiting_identity", "needs_clarification"]) {
      db.prepare("UPDATE scans SET status=? WHERE id=?").run(status, scanId);
      await assert.rejects(attachAnalysisTarget(workspace, scanId, other, request, "topic:different"), /scan_target_unavailable/);
      assert.deepEqual(db.prepare("SELECT target_id, target_input_json FROM scans WHERE id=?").get(scanId), first);
      assert.equal(db.prepare("SELECT status FROM scans WHERE id=?").get(scanId)?.status, status);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM analysis_targets WHERE organization_id=?").get(workspace.organizationId)?.n, 1);
    }
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("discovery storage cannot attribute foreign scan costs to another workspace", async () => {
  const db = createFixture(true);
  try {
    const workspace = { ...userA, organizationId: "org-target-test-a" };
    const discovery: Parameters<typeof storeDiscovery>[2] = {
      status: "unresolved", candidates: [],
      response: {
        provider: "Test", model: "mock", surfaceType: "api_with_search",
        responseText: null, sources: [], citations: [],
        usage: { inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, totalTokens: 15 },
        estimatedCostMicros: 42, durationMs: 1, retryCount: 0, providerRunId: "mock-run",
        timestamp: "2026-01-01T00:00:00Z", error: null,
      },
    };
    const before = db.prepare("SELECT status, discovery_json FROM scans WHERE id='legacy-scan'").get();
    for (const scanId of ["legacy-scan", "missing-scan"]) {
      for (const response of [discovery.response, null]) {
        await assert.rejects(storeDiscovery(workspace, scanId, { ...discovery, response }), /scan_discovery_unavailable/);
      }
    }
    assert.deepEqual(db.prepare("SELECT status, discovery_json FROM scans WHERE id='legacy-scan'").get(), before);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 1);
    const scanId = await createRunningScan({
      workspace, siteId: null, sourceUrl: "Market research", language: "en", country: "Global",
      cacheKey: "discovery-cost-test", methodologyVersion: "readiness-v0.1", scanKind: "entity",
    });
    await storeDiscovery(workspace, scanId, discovery);
    const stored = db.prepare("SELECT status, discovery_json FROM scans WHERE id=?").get(scanId);
    assert.equal(stored?.status, "needs_clarification");
    assert.equal(stored?.discovery_json, JSON.stringify(discovery));
    const cost = db.prepare("SELECT organization_id, scan_id, cost_micros, units FROM cost_ledger WHERE category='entity_discovery'").get();
    assert.equal(cost?.organization_id, workspace.organizationId);
    assert.equal(cost?.scan_id, scanId);
    assert.equal(cost?.cost_micros, 42);
    assert.equal(cost?.units, 15);
    const costsBefore = db.prepare("SELECT * FROM cost_ledger").all();
    for (const status of ["completed", "failed", "awaiting_identity", "needs_clarification"]) {
      db.prepare("UPDATE scans SET status=? WHERE id=?").run(status, scanId);
      const snapshot = db.prepare("SELECT * FROM scans WHERE id=?").get(scanId);
      for (const response of [discovery.response, null]) {
        await assert.rejects(storeDiscovery(workspace, scanId, { ...discovery, response }), /scan_discovery_unavailable/);
        assert.deepEqual(db.prepare("SELECT * FROM scans WHERE id=?").get(scanId), snapshot);
        assert.deepEqual(db.prepare("SELECT * FROM cost_ledger").all(), costsBefore);
      }
    }
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("scan completion atomically rejects foreign, missing and non-running scans and scopes site updates", async () => {
  const db = createFixture(true);
  try {
    const workspace = { ...userA, organizationId: "org-target-test-a" };
    const value = <T>(v: T) => ({ value: v, confidence: 80, evidence: [] });
    const sourceUrl = "https://own.example.test";
    const result: Parameters<typeof completeScan>[2] = {
      sourceUrl, finalUrl: sourceUrl, httpStatus: 200, readinessScore: 75,
      confidence: 80, issueCount: 0, criticalCount: 0, bytesFetched: 100,
      requestCount: 1, methodologyVersion: "readiness-v0.1",
      actualVisibilityStatus: "not_measured",
      categoryScores: { "Technical AEO": 75, "Content readiness": 75, "Authority & entity": 75 },
      findings: [],
      discoveredContext: {
        sourceUrl, brand: value("Own brand"), description: value("Description"),
        category: value("Research"), offerings: value([]), languages: value(["en"]),
        markets: value(["Global"]), intents: value([]), competitors: value([]),
      },
    };
    const visibility: Parameters<typeof completeScan>[3] = {
      status: "not_configured", score: null, confidence: 0, engineRuns: [], prompts: [],
    };
    const tables = ["scans", "sites", "scan_contexts", "scan_findings", "cost_ledger", "audit_logs", "engine_runs", "visibility_evidence"];
    const snapshot = () => tables.map((table) => db.prepare("SELECT * FROM " + table).all());
    const before = snapshot();
    for (const scanId of ["legacy-scan", "missing-scan"]) {
      await assert.rejects(completeScan(workspace, scanId, result, visibility, { hydrate: false }));
      assert.deepEqual(snapshot(), before);
    }
    db.exec("INSERT INTO sites (id,organization_id,host,normalized_url,display_name) VALUES ('own-site','org-target-test-a','own.example.test','https://own.example.test','Original')");
    const scanId = await createRunningScan({
      workspace, siteId: "own-site", sourceUrl, language: "en", country: "Global",
      cacheKey: "completion-ownership-test", methodologyVersion: "readiness-v0.1", scanKind: "website",
    });
    for (const status of ["completed", "failed", "awaiting_identity", "needs_clarification"]) {
      db.prepare("UPDATE scans SET status=? WHERE id=?").run(status, scanId);
      const saved = snapshot();
      await assert.rejects(completeScan(workspace, scanId, result, visibility, { hydrate: false }));
      assert.deepEqual(snapshot(), saved);
    }
    db.prepare("UPDATE scans SET status='running' WHERE id=?").run(scanId);
    await completeScan(workspace, scanId, result, visibility, { hydrate: false });
    assert.equal(db.prepare("SELECT status FROM scans WHERE id=?").get(scanId)?.status, "completed");
    const completed = snapshot();
    await assert.rejects(completeScan(workspace, scanId, result, visibility, { hydrate: false }));
    assert.deepEqual(snapshot(), completed);
    assert.equal(db.prepare("SELECT display_name FROM sites WHERE id='own-site'").get()?.display_name, "Own brand");
    assert.equal(db.prepare("SELECT organization_id FROM cost_ledger WHERE scan_id=?").get(scanId)?.organization_id, workspace.organizationId);

    // Reserve the same valid project again under Essential's one-project limit,
    // then simulate a historical inconsistent association directly in the fixture.
    const corruptId = await createRunningScan({
      workspace, siteId: "own-site", sourceUrl, language: "en", country: "Global",
      cacheKey: "completion-corrupt-link-test", methodologyVersion: "readiness-v0.1", scanKind: "website",
    });
    db.prepare("UPDATE scans SET site_id='legacy-site' WHERE id=?").run(corruptId);
    const legacySite = db.prepare("SELECT * FROM sites WHERE id='legacy-site'").get();
    await completeScan(workspace, corruptId, result, visibility, { hydrate: false });
    assert.deepEqual(db.prepare("SELECT * FROM sites WHERE id='legacy-site'").get(), legacySite);
    assert.equal(db.prepare("SELECT status FROM scans WHERE id=?").get(corruptId)?.status, "completed");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("insights upsert requires an owned running scan and preserves saved reports", async () => {
  const db = createFixture(true);
  try {
    const workspace = { ...userA, organizationId: "org-target-test-a" };
    const input = { kind: "topic" as const, input: "Market research", context: "", language: "en" as const, websiteUrl: null };
    const insights: AnalysisInsights = {
      version: "evidence-insights-v1", level: "detailed", basisKey: "test-basis",
      scope: { models: [], questions: 0, requestedPages: 0, auditedPages: 0, coverageComplete: false, missingCostRuns: 0, recordedProviderCostMicros: 0 },
      byEngine: [], competitors: [], sources: [], pages: [], actionPlan: [], advanced: null, history: [], change: null,
    };
    const rows = () => db.prepare("SELECT * FROM scan_insights ORDER BY scan_id").all();
    db.prepare("INSERT INTO scan_insights (scan_id,details_json) VALUES (?,?)").run("legacy-scan", '{"original":true}');
    db.prepare("UPDATE scans SET status='running' WHERE id='legacy-scan'").run();
    const before = rows();
    for (const id of ["legacy-scan", "missing-scan"]) {
      await assert.rejects(saveInsights(workspace, id, input, insights, null), /scan_insights_unavailable/);
      assert.deepEqual(rows(), before);
    }
    const scanId = await createRunningScan({
      workspace, siteId: null, sourceUrl: input.input, language: "en", country: "Global",
      cacheKey: "insights-ownership-test", methodologyVersion: "readiness-v0.1", scanKind: "entity",
    });
    await saveInsights(workspace, scanId, input, insights, null);
    assert.equal(db.prepare("SELECT details_json FROM scan_insights WHERE scan_id=?").get(scanId)?.details_json, JSON.stringify(insights));
    const updated = { ...insights, basisKey: "updated-basis" };
    await saveInsights(workspace, scanId, input, updated, null);
    assert.equal(db.prepare("SELECT details_json FROM scan_insights WHERE scan_id=?").get(scanId)?.details_json, JSON.stringify(updated));
    const saved = rows();
    for (const status of ["completed", "failed", "awaiting_identity", "needs_clarification"]) {
      db.prepare("UPDATE scans SET status=? WHERE id=?").run(status, scanId);
      await assert.rejects(saveInsights(workspace, scanId, input, insights, null), /scan_insights_unavailable/);
      assert.deepEqual(rows(), saved);
      assert.equal(db.prepare("SELECT status FROM scans WHERE id=?").get(scanId)?.status, status);
    }
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("scan failure is conditional on ownership and the expected active state", async () => {
  const db = createFixture(true);
  try {
    const workspace = { ...userA, organizationId: "org-target-test-a" };
    const scanId = await createRunningScan({
      workspace, siteId: null, sourceUrl: "Market research", language: "en", country: "Global",
      cacheKey: "failure-state-test", methodologyVersion: "readiness-v0.1", scanKind: "entity",
    });
    const snapshot = () => db.prepare("SELECT * FROM scans ORDER BY id").all();
    db.prepare("UPDATE scans SET status='running' WHERE id='legacy-scan'").run();
    const before = snapshot();
    for (const id of ["legacy-scan", "missing-scan"]) {
      assert.equal(await failScan(workspace, id, "Unexpected failure"), false);
      assert.deepEqual(snapshot(), before);
    }
    for (const status of ["completed", "failed", "awaiting_identity", "needs_clarification"]) {
      db.prepare("UPDATE scans SET status=?, error_message='Original', completed_at='2026-01-01 00:00:00' WHERE id=?").run(status, scanId);
      const saved = snapshot();
      assert.equal(await failScan(workspace, scanId, "Late failure"), false);
      assert.deepEqual(snapshot(), saved);
    }
    for (const expected of ["running", "awaiting_identity", "needs_clarification"] as const) {
      db.prepare("UPDATE scans SET status='completed' WHERE id=?").run(scanId);
      const saved = snapshot();
      assert.equal(await failScan(workspace, scanId, "Wrong state", expected), false);
      assert.deepEqual(snapshot(), saved);
      db.prepare("UPDATE scans SET status=? WHERE id=?").run(expected, scanId);
      assert.equal(await failScan(workspace, scanId, "First failure", expected), true);
      const failed = db.prepare("SELECT status, error_message FROM scans WHERE id=?").get(scanId);
      assert.equal(failed?.status, "failed");
      assert.equal(failed?.error_message, "First failure");
      const after = snapshot();
      assert.equal(await failScan(workspace, scanId, "Repeated failure", expected), false);
      assert.deepEqual(snapshot(), after);
    }
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("monitoring schedules require an owned completed scan for the same project", async () => {
  const db = createFixture(true);
  try {
    const workspace = { ...userA, organizationId: "org-target-test-a" };
    const input = { kind: "topic" as const, input: "Market research", context: "", language: "en" as const, websiteUrl: null };
    const target: Parameters<typeof scheduleMonitoring>[3] = {
      kind: "topic", input: input.input, name: input.input, websiteUrl: null,
      aliases: [], category: input.input, language: "en", country: "Global", identityConfirmed: false,
    };
    const policy = analysisPolicy("essential");
    const rows = () => db.prepare("SELECT * FROM monitoring_schedules ORDER BY id").all();
    const scanId = await createRunningScan({
      workspace, siteId: null, sourceUrl: "", language: "en", country: "Global",
      cacheKey: "monitoring-ownership-test", methodologyVersion: "readiness-v0.1",
      scanKind: "entity_visibility", targetInput: input,
    });
    db.prepare("UPDATE scans SET project_key='topic:market research' WHERE id='legacy-scan'").run();
    for (const id of ["legacy-scan", "missing-scan"]) {
      await assert.rejects(scheduleMonitoring(workspace, id, input, target, policy), /monitoring_scan_unavailable/);
      assert.deepEqual(rows(), []);
    }
    for (const status of ["running", "failed", "awaiting_identity", "needs_clarification"]) {
      db.prepare("UPDATE scans SET status=? WHERE id=?").run(status, scanId);
      await assert.rejects(scheduleMonitoring(workspace, scanId, input, target, policy), /monitoring_scan_unavailable/);
      assert.deepEqual(rows(), []);
    }
    db.prepare("UPDATE scans SET status='completed' WHERE id=?").run(scanId);
    await scheduleMonitoring(workspace, scanId, input, target, policy);
    assert.equal(rows().length, 1);
    assert.equal(rows()[0].last_scan_id, scanId);
    assert.equal(rows()[0].organization_id, workspace.organizationId);
    db.prepare("UPDATE monitoring_schedules SET state='paused'").run();
    const saved = rows();
    await assert.rejects(scheduleMonitoring(workspace, "legacy-scan", input, target, policy), /monitoring_scan_unavailable/);
    await assert.rejects(scheduleMonitoring(workspace, scanId, { ...input, input: "Other project" }, target, policy), /monitoring_scan_unavailable/);
    assert.deepEqual(rows(), saved);
    await scheduleMonitoring(workspace, scanId, input, target, policy);
    assert.equal(rows()[0].state, "paused");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});

test("analysis cost receipts cannot be attributed to foreign or missing scans", async () => {
  const db = createFixture(true);
  try {
    const workspace = { ...userA, organizationId: "org-target-test-a" };
    const run: Parameters<typeof recordEngineCost>[2] = {
      id: "cost-ownership-run", provider: "test", model: "test/model",
      surfaceType: "api_with_search", promptId: "prompt", intent: "topic",
      prompt: "Question", language: "en", country: "Global", responseText: "Answer",
      sources: [], citations: [], analysis: {
        brandDetected: "", brandVisible: false, mentionCount: 0,
        recommendationStatus: "unavailable", recommendationPosition: null,
        competitorsMentioned: [], evidence: [],
      },
      usage: { inputTokens: 10, cachedInputTokens: null, outputTokens: 5, totalTokens: 15 },
      estimatedCostMicros: 42, durationMs: 1, error: null, retryCount: 0,
      timestamp: "2026-01-01T00:00:00Z", providerRunId: null,
    };
    const usage = { requestCount: 2, bytesFetched: 100 };
    const costs = () => db.prepare("SELECT * FROM cost_ledger ORDER BY id").all();
    const before = costs();
    for (const id of ["legacy-scan", "missing-scan"]) {
      await recordPageCrawl(workspace, id, "https://example.test/", usage, false);
      await recordEngineCost(workspace, id, run);
      assert.deepEqual(costs(), before);
    }
    const scanId = await createRunningScan({
      workspace, siteId: null, sourceUrl: "", language: "en", country: "Global",
      cacheKey: "cost-ownership", methodologyVersion: "readiness-v0.1", scanKind: "entity_visibility",
    });
    // Actual incurred charges must remain recordable after completion.
    db.prepare("UPDATE scans SET status='completed' WHERE id=?").run(scanId);
    await recordPageCrawl(workspace, scanId, "https://example.test/", usage, false);
    await recordEngineCost(workspace, scanId, run);
    await recordEngineCost(workspace, scanId, run);
    const saved = db.prepare("SELECT organization_id,category,units,cost_micros FROM cost_ledger WHERE scan_id=? ORDER BY category").all(scanId);
    assert.equal(saved.length, 2);
    assert.equal(saved[0].organization_id, workspace.organizationId);
    assert.equal(saved[0].category, "ai_engine");
    assert.equal(saved[0].units, 15);
    assert.equal(saved[0].cost_micros, 42);
    assert.equal(saved[1].organization_id, workspace.organizationId);
    assert.equal(saved[1].category, "crawl");
    assert.equal(saved[1].units, 2);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
  }
});
