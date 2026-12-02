import assert from "node:assert/strict";
import test from "node:test";
import { createFixture, state, userA, userB } from "./target-runtime-fixture";
import { POST as requestReview } from "../app/api/fix-reviews/route";
import { GET as exportReviewEvidence } from "../app/api/fix-reviews/export/route";
import { POST as saveProposal } from "../app/api/fix-proposals/route";
import { POST as decideOnProposal } from "../app/api/fix-proposals/decision/route";
import {
  listFixReviewRequests, listPendingFixReviews,
  listFixProposalHistoryForScan, listFixProposalHistoryForStaff,
} from "../db/fix-review";

type Fixture = ReturnType<typeof createFixture>;

function seed(db: Fixture, active = true) {
  db.exec(`
    INSERT INTO users (id, email, display_name)
      VALUES ('target-test-a', 'a@example.test', 'Tester A');
    INSERT INTO organizations (id, name, owner_user_id)
      VALUES ('review-org-a', 'Review Test', 'target-test-a');
    INSERT INTO organization_members (organization_id, user_id, role)
      VALUES ('review-org-a', 'target-test-a', 'owner');
    INSERT INTO sites (id, organization_id, host, normalized_url, display_name)
      VALUES ('review-site-a', 'review-org-a', 'example.test', 'https://example.test', 'Example');
    INSERT INTO scans (id, organization_id, site_id, requested_by_user_id, status,
                       scan_kind, methodology_version, language, country,
                       readiness_score, source_url, cache_key)
      VALUES ('review-scan-a', 'review-org-a', 'review-site-a', 'target-test-a', 'completed',
              'live_readiness', 'readiness-v0.1', 'en', 'Global',
              70, 'https://example.test', 'review-cache-a');
    INSERT INTO scan_findings (id, scan_id, code, category, severity, status,
                               title, explanation, evidence, source_url,
                               weight, awarded_points, sort_order)
      VALUES ('review-finding-a', 'review-scan-a', 'metadata', 'Technical AEO', 'high', 'fail',
              'Weak metadata', 'Explain the issue', 'Observed metadata', 'https://example.test', 10, 0, 1),
             ('review-finding-passed', 'review-scan-a', 'good-title', 'Technical AEO', 'low', 'pass',
              'Good title', 'No issue', 'Existing title', 'https://example.test', 10, 10, 2);
  `);
  if (active) db.exec(`
    INSERT INTO subscriptions (id, organization_id, plan, status, current_period_end)
    VALUES ('review-paid-a', 'review-org-a', 'essential', 'active', '2099-01-01T00:00:00Z');
  `);
  state.user = userA;
}

function request(body: unknown, origin = "https://recomvia.test") {
  return new Request("https://recomvia.test/api/fix-reviews", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
}

test("paid owner can request review exactly once, retaining zero charges and a single audit entry", async () => {
  const db = createFixture(false, false);
  seed(db);
  const payload = { scanId: "review-scan-a", findingId: "review-finding-a" };
  // The in-memory D1 fixture does not serialize overlapping transactions;
  // exercise repeat-request idempotency sequentially. The database primary key
  // enforces uniqueness independently of this test's scheduling.
  const responses = [
    await requestReview(request(payload)),
    await requestReview(request(payload)),
    await requestReview(request(payload)),
  ];
  const bodies = await Promise.all(responses.map((response) => response.json() as Promise<{
    request: { id: string; status: string };
    alreadyRequested: boolean; approved: boolean; executionEnabled: boolean; creditsCharged: number;
  }>));
  assert.deepEqual(responses.map((response) => response.status).sort(), [200, 200, 201]);
  assert.ok(bodies.every((body) => body.request.status === "review_requested"));
  assert.ok(bodies.every((body) => body.approved === false && body.executionEnabled === false && body.creditsCharged === 0));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fixes").get()?.n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  const saved = db.prepare("SELECT status, kind, credits, approved_at FROM fixes").get();
  assert.deepEqual([saved?.status, saved?.kind, saved?.credits, saved?.approved_at], ["review_requested", "finding_review", 0, null]);
  const list = await listFixReviewRequests(userA.userId, payload.scanId);
  assert.equal(list.length, 1);
  assert.equal(list[0].findingId, payload.findingId);
  const adminId = "staff-private-queue";
  try {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    assert.deepEqual(await listPendingFixReviews(adminId), []);
    assert.deepEqual(await listPendingFixReviews(""), []);
    state.env.RECOMVIA_ADMIN_USER_ID = adminId;
    assert.deepEqual(await listPendingFixReviews(userA.userId), []);
    assert.deepEqual(await listPendingFixReviews(userB.userId), []);
    assert.deepEqual(await listPendingFixReviews(""), []);
    const staffQueue = await listPendingFixReviews(adminId);
    assert.equal(staffQueue.length, 1);
    assert.equal(staffQueue[0].findingTitle, "Weak metadata");
    assert.equal(staffQueue[0].website, "https://example.test");
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    assert.deepEqual(await listPendingFixReviews(adminId), []);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
  }
  db.close();
});

test("review reader hides saved proposals when Fix Center entitlement expires and restores them on renewal", async () => {
  const db = createFixture(false, false);
  seed(db);
  const scanId = "review-scan-a";
  const staff = { userId: "staff-reader-entitlement", email: "reader-staff@example.test",
    displayName: "Staff", fullName: "Review Staff" };
  try {
    assert.equal((await requestReview(request({ scanId, findingId: "review-finding-a" }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    assert.equal((await saveProposal(proposalRequest({
      fixId: "review_review-finding-a",
      scope: "Service page metadata",
      proposedText: "Draft a clear description based on the stored evidence.",
      rationale: "The saved finding identifies missing useful metadata.",
      rollbackPlan: "Restore the verified original metadata from backup.",
    }))).status, 201);
    state.user = userA;
    const before = await listFixReviewRequests(userA.userId, scanId);
    assert.equal(before.length, 1);
    assert.equal(before[0].proposalVersion, 1);
    const history = await listFixProposalHistoryForScan(userA.userId, scanId);
    assert.equal(history.length, 1);
    // Simulate expiration after report authorization, immediately before the
    // final proposal read. Each customer reader must independently fail closed.
    const d1 = state.env.DB as { prepare: (query: string) => unknown };
    const originalPrepare = d1.prepare.bind(d1);
    for (const [marker, read, expected] of [
      ["SELECT f.id, f.finding_id AS findingId", listFixReviewRequests, before],
      ["SELECT p.id AS proposalId, f.id AS fixId", listFixProposalHistoryForScan, history],
    ] as const) {
      let injected = false;
      d1.prepare = (query) => {
        if (query.includes(marker)) {
          injected = true;
          db.exec("UPDATE subscriptions SET current_period_end = '2000-01-01T00:00:00Z' WHERE id = 'review-paid-a'");
        }
        return originalPrepare(query);
      };
      try {
        assert.deepEqual(await read(userA.userId, scanId), []);
        assert.equal(injected, true);
      } finally {
        d1.prepare = originalPrepare;
        db.exec("UPDATE subscriptions SET current_period_end = '2099-01-01T00:00:00Z' WHERE id = 'review-paid-a'");
      }
      assert.deepEqual(await read(userA.userId, scanId), expected);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 2);
    db.exec("UPDATE subscriptions SET current_period_end = '2000-01-01T00:00:00Z' WHERE id = 'review-paid-a'");
    assert.deepEqual(await listFixReviewRequests(userA.userId, scanId), []);
    db.exec("UPDATE subscriptions SET current_period_end = '2099-01-01T00:00:00Z' WHERE id = 'review-paid-a'");
    assert.deepEqual(await listFixReviewRequests(userA.userId, scanId), before);
    assert.deepEqual(await listFixReviewRequests(userB.userId, scanId), []);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_versions").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("free users and failed findings are never eligible", async () => {
  const db = createFixture(false, false);
  seed(db, false);
  const noSubscription = await requestReview(request({ scanId: "review-scan-a", findingId: "review-finding-a" }));
  assert.equal(noSubscription.status, 404);
  db.exec("INSERT INTO subscriptions (id, organization_id, plan, status, current_period_end) VALUES ('paid','review-org-a','growth','active','2099-01-01T00:00:00Z')");
  const alreadyPassed = await requestReview(request({ scanId: "review-scan-a", findingId: "review-finding-passed" }));
  assert.equal(alreadyPassed.status, 404);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fixes").get()?.n, 0);
  db.close();
});

test("foreign organization cannot request another account's findings or retrieve their requests", async () => {
  const db = createFixture(false, false);
  seed(db);
  db.exec(`
    INSERT INTO users (id, email, display_name) VALUES ('target-test-b','b@example.test','Tester B');
    INSERT INTO organizations (id, name, owner_user_id) VALUES ('review-org-b','Other Organization','target-test-b');
    INSERT INTO organization_members (organization_id, user_id, role) VALUES ('review-org-b','target-test-b','owner');
    INSERT INTO subscriptions (id, organization_id, plan, status, current_period_end)
      VALUES ('review-paid-b','review-org-b','pro','active','2099-01-01T00:00:00Z');
  `);
  state.user = userB;
  const response = await requestReview(request({ scanId: "review-scan-a", findingId: "review-finding-a" }));
  assert.equal(response.status, 404);
  assert.deepEqual(await listFixReviewRequests(userB.userId, "review-scan-a"), []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fixes").get()?.n, 0);
  db.close();
});

test("review endpoint rejects cross-origin, malformed or anonymous submissions", async () => {
  const db = createFixture(false, false);
  seed(db);
  const payload = { scanId: "review-scan-a", findingId: "review-finding-a" };
  assert.equal((await requestReview(request(payload, "https://attacker.example"))).status, 403);
  assert.equal((await requestReview(request(null))).status, 400);
  assert.equal((await requestReview(request({ scanId: 5, findingId: "review-finding-a" }))).status, 400);
  state.user = null;
  assert.equal((await requestReview(request(payload))).status, 401);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fixes").get()?.n, 0);
  db.close();
});

function proposalRequest(body: unknown, origin = "https://recomvia.test") {
  return new Request("https://recomvia.test/api/fix-proposals", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
}

test("staff proposal versions are immutable, account-scoped and never apply changes or credits", async () => {
  const db = createFixture(false, false);
  seed(db);
  const reviewResponse = await requestReview(request({
    scanId: "review-scan-a", findingId: "review-finding-a",
  }));
  assert.equal(reviewResponse.status, 201);
  const staff = {
    userId: "staff-recomvia-review",
    email: "staff@example.test", displayName: "Staff", fullName: "Review Staff",
  };
  state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
  state.user = staff;
  try {
    const firstDraft = {
      fixId: "review_review-finding-a",
      scope: "Meta description on the submitted public page",
      proposedText: "Draft an accurate, concise description for the existing service page.",
      rationale: "The stored finding indicates the current description lacks useful detail.",
      rollbackPlan: "Restore the confirmed original metadata from the verified backup.",
    };
    const firstResponse = await saveProposal(proposalRequest(firstDraft));
    assert.equal(firstResponse.status, 201);
    const firstBody = await firstResponse.json() as { proposal: { id: string; version: number }; applied: boolean; approved: boolean; creditsCharged: number };
    assert.deepEqual([firstBody.proposal.version, firstBody.applied, firstBody.approved, firstBody.creditsCharged], [1, false, false, 0]);

    const secondResponse = await saveProposal(proposalRequest({
      ...firstDraft, proposedText: "Revised draft that remains only a suggestion until reviewed.",
    }));
    assert.equal(secondResponse.status, 201);
    const secondBody = await secondResponse.json() as { proposal: { version: number } };
    assert.equal(secondBody.proposal.version, 2);

    state.user = userA;
    const visible = await listFixReviewRequests(userA.userId, "review-scan-a");
    const history = await listFixProposalHistoryForScan(userA.userId, "review-scan-a");
    assert.deepEqual(history.map((entry) => entry.version), [2, 1]);
    assert.match(history[0].proposedText, /Revised draft/);
    assert.match(history[1].proposedText, /accurate, concise/);
    assert.equal(history[0].decision, null);
    assert.deepEqual(await listFixProposalHistoryForScan(userB.userId, "review-scan-a"), []);
    assert.deepEqual(await listFixProposalHistoryForStaff("unauthorized"), []);
    const staffHistory = await listFixProposalHistoryForStaff(staff.userId);
    assert.equal(staffHistory.length, 2);
    assert.equal(visible.length, 1);
    assert.equal(visible[0].proposalVersion, 2);
    assert.match(visible[0].proposedText || "", /Revised draft/);
    assert.match(visible[0].rollbackPlan || "", /Restore the confirmed original/);
    const otherUser = await listFixReviewRequests(userB.userId, "review-scan-a");
    assert.equal(otherUser.length, 0);

    const versions = db.prepare(
      "SELECT version, proposed_text FROM fix_proposal_versions ORDER BY version"
    ).all() as Array<{ version: number; proposed_text: string }>;
    assert.deepEqual(versions.map((item) => item.version), [1, 2]);
    assert.match(versions[0].proposed_text, /accurate, concise/);
    assert.match(versions[1].proposed_text, /Revised draft/);
    assert.equal(db.prepare("SELECT status FROM fixes WHERE id = ?").get(firstDraft.fixId)?.status, "proposal_ready");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 3);
    assert.equal(db.prepare("SELECT approved_at FROM fixes WHERE id = ?").get(firstDraft.fixId)?.approved_at, null);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("staff proposal endpoint enforces admin identity, same-origin and input bounds", async () => {
  const db = createFixture(false, false);
  seed(db);
  const data = {
    fixId: "review_review-finding-a",
    scope: "Meta description on public page",
    proposedText: "A non-executable draft for improvement.",
    rationale: "The real finding is incomplete.",
    rollbackPlan: "Restore the saved original page revision.",
  };
  state.env.RECOMVIA_ADMIN_USER_ID = "staff-recomvia-review";
  try {
    assert.equal((await saveProposal(proposalRequest(data))).status, 404);
    state.user = { userId: "staff-recomvia-review", email: "staff@example.test", displayName: "Staff", fullName: "Staff" };
    assert.equal((await saveProposal(proposalRequest(data, "https://foreign.example"))).status, 403);
    assert.equal((await saveProposal(proposalRequest({ ...data, rollbackPlan: "no" }))).status, 400);
    assert.equal((await saveProposal(proposalRequest({ ...data, fixId: "review_does-not-exist" }))).status, 404);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_versions").get()?.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

function decisionRequest(body: unknown, origin = "https://recomvia.test") {
  return new Request("https://recomvia.test/api/fix-proposals/decision", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
}

test("customer decision is version-bound, idempotent and never authorizes execution or credits", async () => {
  const db = createFixture(false, false);
  seed(db);
  const staff = {
    userId: "staff-proposal-decision",
    email: "decision-staff@example.test", displayName: "Staff", fullName: "Review Staff",
  };
  const template = {
    fixId: "review_review-finding-a",
    scope: "Meta description of the submitted service page",
    proposedText: "A precise description based on the website evidence.",
    rationale: "The stored finding shows an unclear service description.",
    rollbackPlan: "Restore the verified original text from the saved revision.",
  };
  try {
    assert.equal((await requestReview(request({ scanId: "review-scan-a", findingId: "review-finding-a" }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    const drafted = await saveProposal(proposalRequest(template));
    assert.equal(drafted.status, 201);
    const first = await drafted.json() as { proposal: { id: string; version: number } };
    state.user = userA;
    const payload = { scanId: "review-scan-a", proposalId: first.proposal.id, decision: "accepted_for_planning" };
    const accepted = await decideOnProposal(decisionRequest(payload));
    assert.equal(accepted.status, 201);
    const answer = await accepted.json() as {
      applied: boolean; approvedForExecution: boolean; creditsCharged: number;
      decision: { proposalId: string; decision: string };
    };
    assert.equal(answer.decision.proposalId, first.proposal.id);
    assert.deepEqual([answer.decision.decision, answer.applied, answer.approvedForExecution, answer.creditsCharged],
      ["accepted_for_planning", false, false, 0]);
    assert.equal((await decideOnProposal(decisionRequest(payload))).status, 200);
    assert.equal((await decideOnProposal(decisionRequest({ ...payload, decision: "changes_requested", comment: "Please revise." }))).status, 409);
    assert.equal((await decideOnProposal(decisionRequest({ ...payload, comment: "ملاحظة جديدة" }))).status, 409);
    assert.equal(db.prepare("SELECT status FROM fixes WHERE id = ?").get(template.fixId)?.status, "proposal_reviewed");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_decisions").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 3);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
    assert.equal(db.prepare("SELECT approved_at FROM fixes WHERE id = ?").get(template.fixId)?.approved_at, null);

    state.user = staff;
    const revision = await saveProposal(proposalRequest({ ...template, proposedText: "An updated and separately reviewed suggestion." }));
    assert.equal(revision.status, 201);
    const second = await revision.json() as { proposal: { id: string; version: number } };
    assert.equal(second.proposal.version, 2);
    state.user = userA;
    assert.equal((await decideOnProposal(decisionRequest(payload))).status, 409);
    assert.equal(db.prepare("SELECT status FROM fixes WHERE id = ?").get(template.fixId)?.status, "proposal_ready");
    const revisionDecision = {
      scanId: "review-scan-a", proposalId: second.proposal.id,
      decision: "changes_requested", comment: "Please clarify the intended audience and include source evidence. توضيح المصادر",
    };
    assert.equal((await decideOnProposal(decisionRequest(revisionDecision))).status, 201);
    const beforeReplay = db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n;
    const exactReplay = await decideOnProposal(decisionRequest({
      ...revisionDecision, comment: "  " + revisionDecision.comment + "  ",
    }));
    assert.equal(exactReplay.status, 200);
    const replayBody = await exactReplay.json() as { alreadyRecorded: boolean; decision: { comment: string } };
    assert.equal(replayBody.alreadyRecorded, true);
    assert.equal(replayBody.decision.comment, revisionDecision.comment);
    const mismatchedReplay = await decideOnProposal(decisionRequest({
      ...revisionDecision, comment: "يرجى تغيير خطة التراجع أيضًا",
    }));
    assert.equal(mismatchedReplay.status, 409);
    assert.deepEqual(await mismatchedReplay.json(), { code: "proposal_changed" });
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, beforeReplay);
    assert.equal(db.prepare("SELECT status FROM fixes WHERE id = ?").get(template.fixId)?.status, "changes_requested");
    const latest = await listFixReviewRequests(userA.userId, "review-scan-a");
    assert.equal(latest[0].proposalVersion, 2);
    assert.equal(latest[0].decision, "changes_requested");
    const versionHistory = await listFixProposalHistoryForScan(userA.userId, "review-scan-a");
    assert.deepEqual(versionHistory.map((entry) => entry.version), [2, 1]);
    assert.deepEqual(versionHistory.map((entry) => entry.decision), [
      "changes_requested", "accepted_for_planning",
    ]);
    assert.match(versionHistory[0].decisionComment || "", /clarify/);
    assert.equal(versionHistory[1].decisionComment, "");
    assert.match(latest[0].decisionComment || "", /clarify/);
    assert.equal((await listFixReviewRequests(userB.userId, "review-scan-a")).length, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_decisions").get()?.n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("proposal decision endpoint rejects foreign accounts, forged origin and missing reasons", async () => {
  const db = createFixture(false, false);
  seed(db);
  try {
    const valid = {
      scanId: "review-scan-a",
      proposalId: "proposal_known-only-to-owner",
      decision: "changes_requested",
      comment: "This proposal needs clarification.",
    };
    assert.equal((await decideOnProposal(decisionRequest(valid, "https://evil.example"))).status, 403);
    assert.equal((await decideOnProposal(decisionRequest({ ...valid, comment: "no" }))).status, 400);
    assert.equal((await decideOnProposal(decisionRequest(null))).status, 400);
    state.user = userB;
    assert.equal((await decideOnProposal(decisionRequest(valid))).status, 404);
    state.user = null;
    assert.equal((await decideOnProposal(decisionRequest(valid))).status, 401);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_decisions").get()?.n, 0);
  } finally {
    db.close();
  }
});

test("Fix Center export is account-scoped, no-store and includes only saved proposal evidence", async () => {
  const db = createFixture(false, false);
  seed(db);
  const staff = {
    userId: "staff-export-review",
    email: "export-staff@example.test", displayName: "Staff", fullName: "Review Staff",
  };
  try {
    const query = new Request("https://recomvia.test/api/fix-reviews/export?scan=review-scan-a");
    assert.equal((await exportReviewEvidence(query)).status, 200);
    assert.equal((await requestReview(request({ scanId: "review-scan-a", findingId: "review-finding-a" }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    const draft = await saveProposal(proposalRequest({
      fixId: "review_review-finding-a",
      scope: "Public page metadata field",
      proposedText: "Document the intended metadata revision for a service page.",
      rationale: "The finding contains observed evidence of weak metadata.",
      rollbackPlan: "Restore the verified original metadata from the saved revision.",
    }));
    assert.equal(draft.status, 201);
    state.user = userA;
    const response = await exportReviewEvidence(query);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("Content-Type") || "", /application\/json/);
    assert.match(response.headers.get("Cache-Control") || "", /no-store/);
    assert.match(response.headers.get("Content-Disposition") || "", /attachment/);
    const data = await response.json() as {
      scanId: string; executionEnabled: boolean; siteBackupIncluded: boolean; creditsCharged: number;
      reviews: Array<{ reviewId: string; finding: { id: string }; proposals: Array<{ version: number; rollbackPlan: string }> }>;
    };
    assert.equal(data.scanId, "review-scan-a");
    assert.deepEqual([data.executionEnabled, data.siteBackupIncluded, data.creditsCharged], [false, false, 0]);
    assert.equal(data.reviews.length, 1);
    assert.equal(data.reviews[0].finding.id, "review-finding-a");
    assert.equal(data.reviews[0].proposals.length, 1);
    assert.match(data.reviews[0].proposals[0].rollbackPlan, /Restore the verified original/);
    // Revoke access immediately before the final lightweight export gate,
    // after both private evidence reads have completed.
    const d1 = state.env.DB as { prepare: (query: string) => unknown };
    const originalPrepare = d1.prepare.bind(d1);
    let injected = false;
    d1.prepare = (sql) => {
      if (sql.includes("SELECT s.id AS authorizedScanId")) {
        injected = true;
        db.exec("UPDATE subscriptions SET current_period_end = '2000-01-01T00:00:00Z' WHERE id = 'review-paid-a'");
      }
      return originalPrepare(sql);
    };
    try {
      const revoked = await exportReviewEvidence(query);
      assert.equal(injected, true);
      assert.equal(revoked.status, 404);
      assert.equal(revoked.headers.get("Content-Disposition"), null);
      assert.deepEqual(await revoked.json(), { code: "not_found" });
    } finally {
      d1.prepare = originalPrepare;
      db.exec("UPDATE subscriptions SET current_period_end = '2099-01-01T00:00:00Z' WHERE id = 'review-paid-a'");
    }
    const renewed = await exportReviewEvidence(query);
    assert.equal(renewed.status, 200);
    const restored = await renewed.json() as typeof data;
    assert.deepEqual(restored.reviews, data.reviews);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 2);
    state.user = userB;
    const foreign = await exportReviewEvidence(query);
    assert.equal(foreign.status, 404);
    assert.match(foreign.headers.get("Cache-Control") || "", /no-store/);
    state.user = null;
    assert.equal((await exportReviewEvidence(query)).status, 401);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("rejected decision replays cannot change status or recreate an audit from an existing decision", async () => {
  const db = createFixture(false, false);
  seed(db);
  const staff = {
    userId: "staff-replay-guard",
    email: "replay-staff@example.test", displayName: "Staff", fullName: "Review Staff",
  };
  const fixId = "review_review-finding-a";
  try {
    assert.equal((await requestReview(request({
      scanId: "review-scan-a", findingId: "review-finding-a",
    }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    const draft = await saveProposal(proposalRequest({
      fixId, scope: "Service page metadata",
      proposedText: "Draft a clear description for the submitted service.",
      rationale: "The stored evidence shows missing useful metadata.",
      rollbackPlan: "Restore the verified original description.",
    }));
    assert.equal(draft.status, 201);
    const { proposal } = await draft.json() as { proposal: { id: string } };
    state.user = userA;
    const payload = {
      scanId: "review-scan-a", proposalId: proposal.id, decision: "accepted_for_planning",
    };
    assert.equal((await decideOnProposal(decisionRequest(payload))).status, 201);
    assert.equal((await decideOnProposal(decisionRequest(payload))).status, 200);
    assert.equal(db.prepare("SELECT status FROM fixes WHERE id = ?").get(fixId)?.status, "proposal_reviewed");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'fix_proposal_decision'").get()?.n, 1);

    // Simulate an inconsistent restored snapshot in the disposable fixture.
    // An existing immutable decision must not authorize any replay side effects.
    db.prepare("UPDATE fixes SET status = 'proposal_ready' WHERE id = ?").run(fixId);
    db.exec("DELETE FROM audit_logs WHERE action = 'fix_proposal_decision'");
    const before = db.prepare("SELECT status, updated_at FROM fixes WHERE id = ?").get(fixId);
    const conflict = await decideOnProposal(decisionRequest({
      ...payload, decision: "changes_requested", comment: "Please revise the proposed wording.",
    }));
    assert.equal(conflict.status, 409);
    assert.deepEqual(db.prepare("SELECT status, updated_at FROM fixes WHERE id = ?").get(fixId), before);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'fix_proposal_decision'").get()?.n, 0);
    assert.equal((await decideOnProposal(decisionRequest(payload))).status, 200);
    assert.deepEqual(db.prepare("SELECT status, updated_at FROM fixes WHERE id = ?").get(fixId), before);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'fix_proposal_decision'").get()?.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_decisions").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("review intake replays never recreate missing audit entries", async () => {
  const db = createFixture(false, false);
  seed(db);
  const payload = { scanId: "review-scan-a", findingId: "review-finding-a" };
  try {
    assert.equal((await requestReview(request(payload))).status, 201);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'fix_review_requested'").get()?.n, 1);
    assert.equal((await requestReview(request(payload))).status, 200);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'fix_review_requested'").get()?.n, 1);

    // Simulate a missing audit in a restored, disposable SQLite snapshot.
    // Repeating an existing request is not a new audit-worthy action.
    db.exec("DELETE FROM audit_logs WHERE action = 'fix_review_requested'");
    const before = db.prepare("SELECT id, status, updated_at FROM fixes").all();
    const repeated = await requestReview(request(payload));
    assert.equal(repeated.status, 200);
    const body = await repeated.json() as { alreadyRequested: boolean; creditsCharged: number };
    assert.deepEqual([body.alreadyRequested, body.creditsCharged], [true, 0]);
    assert.deepEqual(db.prepare("SELECT id, status, updated_at FROM fixes").all(), before);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'fix_review_requested'").get()?.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    db.close();
  }
});

test("proposal decision reads and replays reject inconsistent organization or fix associations", async () => {
  const db = createFixture(false, false);
  seed(db);
  const staff = {
    userId: "staff-decision-scope",
    email: "scope-staff@example.test", displayName: "Staff", fullName: "Review Staff",
  };
  const fixId = "review_review-finding-a";
  const scanId = "review-scan-a";
  const comment = "Private decision text for scope regression.";
  try {
    assert.equal((await requestReview(request({ scanId, findingId: "review-finding-a" }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    const draft = await saveProposal(proposalRequest({
      fixId, scope: "Service page metadata",
      proposedText: "Draft a precise description for the submitted service.",
      rationale: "The saved finding shows incomplete metadata.",
      rollbackPlan: "Restore the verified original description.",
    }));
    assert.equal(draft.status, 201);
    const { proposal } = await draft.json() as { proposal: { id: string } };
    state.user = userA;
    const payload = { scanId, proposalId: proposal.id, decision: "changes_requested", comment };
    assert.equal((await decideOnProposal(decisionRequest(payload))).status, 201);

    db.exec(`
      INSERT INTO users (id, email, display_name) VALUES ('target-test-b','b@example.test','Tester B');
      INSERT INTO organizations (id, name, owner_user_id) VALUES ('review-org-b','Other Organization','target-test-b');
      INSERT INTO fixes (id, organization_id, site_id, scan_id, finding_id, kind, status, credits)
      VALUES ('other-fix','review-org-a','review-site-a','review-scan-a','review-finding-passed','finding_review','review_requested',0);
    `);
    // Independently valid foreign keys do not guarantee a consistent association.
    // Simulate inconsistent rows only inside the disposable test fixture.
    for (const [organizationId, associatedFixId] of [
      ["review-org-b", fixId], ["review-org-a", "other-fix"],
    ]) {
      db.prepare("UPDATE fix_proposal_decisions SET organization_id = ?, fix_id = ? WHERE proposal_id = ?")
        .run(organizationId, associatedFixId, proposal.id);
      const latest = await listFixReviewRequests(userA.userId, scanId);
      const current = latest.find((entry) => entry.id === fixId);
      assert.equal(current?.proposalId, proposal.id);
      assert.equal(current?.decision, null);
      assert.equal(current?.decisionComment, null);
      for (const history of [
        await listFixProposalHistoryForScan(userA.userId, scanId),
        await listFixProposalHistoryForStaff(staff.userId),
      ]) {
        const entry = history.find((item) => item.proposalId === proposal.id);
        assert.ok(entry);
        assert.deepEqual([entry.decision, entry.decisionComment, entry.decisionAt], [null, null, null]);
      }
      assert.equal((await decideOnProposal(decisionRequest(payload))).status, 409);
      const exported = await exportReviewEvidence(new Request("https://recomvia.test/api/fix-reviews/export?scan=review-scan-a"));
      assert.equal(exported.status, 200);
      assert.ok(!(await exported.text()).includes(comment));
    }
    db.prepare("UPDATE fix_proposal_decisions SET organization_id = ?, fix_id = ? WHERE proposal_id = ?")
      .run("review-org-a", fixId, proposal.id);
    assert.equal((await decideOnProposal(decisionRequest(payload))).status, 200);
    assert.equal((await listFixProposalHistoryForScan(userA.userId, scanId))[0].decisionComment, comment);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_decisions").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("staff queue only previews proposal versions belonging to the fix organization", async () => {
  const db = createFixture(false, false);
  seed(db);
  const staff = {
    userId: "staff-queue-scope",
    email: "queue-staff@example.test", displayName: "Staff", fullName: "Review Staff",
  };
  const fixId = "review_review-finding-a";
  const original = "Draft a clear description for the submitted public page.";
  const revised = "Revised private proposal text for the scope regression.";
  try {
    assert.equal((await requestReview(request({
      scanId: "review-scan-a", findingId: "review-finding-a",
    }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    const draft = {
      fixId, scope: "Service page metadata",
      proposedText: original,
      rationale: "The saved finding shows incomplete metadata.",
      rollbackPlan: "Restore the verified original description.",
    };
    assert.equal((await saveProposal(proposalRequest(draft))).status, 201);
    assert.equal((await saveProposal(proposalRequest({ ...draft, proposedText: revised }))).status, 201);
    const preview = async () => {
      const item = (await listPendingFixReviews(staff.userId)).find((entry) => entry.id === fixId);
      assert.ok(item);
      return [item.proposalVersion, item.proposedText];
    };
    assert.deepEqual(await preview(), [2, revised]);

    // Simulate inconsistent foreign-key associations in an isolated restored snapshot.
    db.exec(`
      INSERT INTO users (id, email, display_name) VALUES ('target-test-b','b@example.test','Tester B');
      INSERT INTO organizations (id, name, owner_user_id) VALUES ('review-org-b','Other Organization','target-test-b');
    `);
    db.prepare("UPDATE fix_proposal_versions SET organization_id = ? WHERE fix_id = ? AND version = 2")
      .run("review-org-b", fixId);
    assert.deepEqual(await preview(), [1, original]);
    db.prepare("UPDATE fix_proposal_versions SET organization_id = ? WHERE fix_id = ? AND version = 1")
      .run("review-org-b", fixId);
    assert.deepEqual(await preview(), [null, null]);

    db.prepare("UPDATE fix_proposal_versions SET organization_id = ? WHERE fix_id = ?")
      .run("review-org-a", fixId);
    assert.deepEqual(await preview(), [2, revised]);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_versions").get()?.n, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("staff proposal drafting rejects inconsistent review targets without modifying saved state", async () => {
  const db = createFixture(false, false);
  seed(db);
  const staff = {
    userId: "staff-target-integrity", email: "target-staff@example.test",
    displayName: "Staff", fullName: "Review Staff",
  };
  const fixId = "review_review-finding-a";
  try {
    assert.equal((await requestReview(request({
      scanId: "review-scan-a", findingId: "review-finding-a",
    }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    const draft = {
      fixId, scope: "Service page metadata",
      proposedText: "Draft a precise description for the submitted service.",
      rationale: "The saved finding identifies incomplete metadata.",
      rollbackPlan: "Restore the verified original description.",
    };
    assert.equal((await saveProposal(proposalRequest(draft))).status, 201);
    db.exec(`
      INSERT INTO sites (id, organization_id, host, normalized_url, display_name)
      VALUES ('review-site-other', 'review-org-a', 'other.test', 'https://other.test', 'Other');
    `);
    const before = db.prepare("SELECT status, updated_at FROM fixes WHERE id = ?").get(fixId);
    // Valid individual foreign keys can still point to inconsistent review targets.
    for (const [corrupt, restore] of [
      ["UPDATE fixes SET site_id = 'review-site-other' WHERE id = ?", "UPDATE fixes SET site_id = 'review-site-a' WHERE id = ?"],
      ["UPDATE fixes SET finding_id = 'review-finding-passed' WHERE id = ?", "UPDATE fixes SET finding_id = 'review-finding-a' WHERE id = ?"],
    ]) {
      db.prepare(corrupt).run(fixId);
      assert.equal((await saveProposal(proposalRequest(draft))).status, 404);
      assert.deepEqual(db.prepare("SELECT status, updated_at FROM fixes WHERE id = ?").get(fixId), before);
      db.prepare(restore).run(fixId);
    }
    db.exec("UPDATE scans SET readiness_score = NULL WHERE id = 'review-scan-a'");
    assert.equal((await saveProposal(proposalRequest(draft))).status, 404);
    assert.deepEqual(db.prepare("SELECT status, updated_at FROM fixes WHERE id = ?").get(fixId), before);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_versions").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'fix_proposal_drafted'").get()?.n, 1);
    db.exec("UPDATE scans SET readiness_score = 70 WHERE id = 'review-scan-a'");
    const restored = await saveProposal(proposalRequest(draft));
    assert.equal(restored.status, 201);
    const body = await restored.json() as { proposal: { version: number } };
    assert.equal(body.proposal.version, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("staff queue hides inconsistent or ineligible review targets without changing saved requests", async () => {
  const db = createFixture(false, false);
  seed(db);
  const staffId = "staff-queue-target";
  const fixId = "review_review-finding-a";
  try {
    assert.equal((await requestReview(request({
      scanId: "review-scan-a", findingId: "review-finding-a",
    }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staffId;
    db.exec(`
      INSERT INTO sites (id, organization_id, host, normalized_url, display_name)
      VALUES ('review-site-other', 'review-org-a', 'other.test', 'https://other.test', 'Other');
    `);
    const visible = async () => (await listPendingFixReviews(staffId)).some((entry) => entry.id === fixId);
    assert.equal(await visible(), true);
    const before = db.prepare("SELECT * FROM fixes WHERE id = ?").get(fixId);
    const auditsBefore = db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get();
    for (const [corrupt, restore] of [
      ["UPDATE fixes SET site_id = 'review-site-other' WHERE id = 'review_review-finding-a'", "UPDATE fixes SET site_id = 'review-site-a' WHERE id = 'review_review-finding-a'"],
      ["UPDATE fixes SET finding_id = 'review-finding-passed' WHERE id = 'review_review-finding-a'", "UPDATE fixes SET finding_id = 'review-finding-a' WHERE id = 'review_review-finding-a'"],
      ["UPDATE scans SET readiness_score = NULL WHERE id = 'review-scan-a'", "UPDATE scans SET readiness_score = 70 WHERE id = 'review-scan-a'"],
    ]) {
      db.exec(corrupt);
      assert.equal(await visible(), false);
      db.exec(restore);
      assert.equal(await visible(), true);
    }
    assert.deepEqual(db.prepare("SELECT * FROM fixes WHERE id = ?").get(fixId), before);
    assert.deepEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get(), auditsBefore);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});


test("customer decisions and replays reject inconsistent review targets without side effects", async () => {
  const db = createFixture(false, false);
  seed(db);
  const staff = {
    userId: "staff-customer-target", email: "customer-target@example.test",
    displayName: "Staff", fullName: "Review Staff",
  };
  const fixId = "review_review-finding-a";
  try {
    assert.equal((await requestReview(request({
      scanId: "review-scan-a", findingId: "review-finding-a",
    }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    const drafted = await saveProposal(proposalRequest({
      fixId, scope: "Service page metadata",
      proposedText: "Draft a precise description for the submitted service.",
      rationale: "The saved finding identifies incomplete metadata.",
      rollbackPlan: "Restore the verified original description.",
    }));
    assert.equal(drafted.status, 201);
    const { proposal } = await drafted.json() as { proposal: { id: string } };
    state.user = userA;
    const payload = { scanId: "review-scan-a", proposalId: proposal.id, decision: "accepted_for_planning" };
    db.exec(`
      INSERT INTO sites (id, organization_id, host, normalized_url, display_name)
      VALUES ('review-site-other', 'review-org-a', 'other.test', 'https://other.test', 'Other');
    `);
    const corruptions = [
      ["UPDATE fixes SET site_id = 'review-site-other' WHERE id = ?", "UPDATE fixes SET site_id = 'review-site-a' WHERE id = ?"],
      ["UPDATE fixes SET finding_id = 'review-finding-passed' WHERE id = ?", "UPDATE fixes SET finding_id = 'review-finding-a' WHERE id = ?"],
    ];
    for (const expectedCount of [0, 1]) {
      const before = db.prepare("SELECT status, updated_at FROM fixes WHERE id = ?").get(fixId);
      const audits = db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get();
      for (const [corrupt, restore] of corruptions) {
        db.prepare(corrupt).run(fixId);
        assert.equal((await decideOnProposal(decisionRequest(payload))).status, 409);
        assert.deepEqual(db.prepare("SELECT status, updated_at FROM fixes WHERE id = ?").get(fixId), before);
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_decisions").get()?.n, expectedCount);
        assert.deepEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get(), audits);
        db.prepare(restore).run(fixId);
      }
      assert.equal((await decideOnProposal(decisionRequest(payload))).status, expectedCount === 0 ? 201 : 200);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_decisions").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'fix_proposal_decision'").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("proposal readers and evidence export hide inconsistent targets without deleting history", async () => {
  const db = createFixture(false, false);
  seed(db);
  const scanId = "review-scan-a";
  const fixId = "review_review-finding-a";
  const staff = {
    userId: "staff-history-target", email: "history-target@example.test",
    displayName: "Staff", fullName: "Review Staff",
  };
  const proposedText = "Private proposal for the verified target only.";
  try {
    assert.equal((await requestReview(request({ scanId, findingId: "review-finding-a" }))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    assert.equal((await saveProposal(proposalRequest({
      fixId, scope: "Service page metadata", proposedText,
      rationale: "The stored evidence shows incomplete metadata.",
      rollbackPlan: "Restore the verified original description.",
    }))).status, 201);
    state.user = userA;
    const readAll = () => Promise.all([
      listFixReviewRequests(userA.userId, scanId),
      listFixProposalHistoryForScan(userA.userId, scanId),
      listFixProposalHistoryForStaff(staff.userId),
    ]);
    const before = await readAll();
    assert.ok(before.every((rows) => rows.length === 1 && rows[0].proposedText === proposedText));
    const audits = db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get();
    db.exec(`
      INSERT INTO sites (id, organization_id, host, normalized_url, display_name)
      VALUES ('review-site-other', 'review-org-a', 'other.test', 'https://other.test', 'Other');
    `);
    for (const [corrupt, restore] of [
      ["UPDATE fixes SET site_id = 'review-site-other' WHERE id = ?", "UPDATE fixes SET site_id = 'review-site-a' WHERE id = ?"],
      ["UPDATE fixes SET finding_id = 'review-finding-passed' WHERE id = ?", "UPDATE fixes SET finding_id = 'review-finding-a' WHERE id = ?"],
    ]) {
      db.prepare(corrupt).run(fixId);
      assert.deepEqual(await readAll(), [[], [], []]);
      const exported = await exportReviewEvidence(new Request("https://recomvia.test/api/fix-reviews/export?scan=review-scan-a"));
      assert.equal(exported.status, 200);
      assert.deepEqual((await exported.json() as { reviews: unknown[] }).reviews, []);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_versions").get()?.n, 1);
      assert.deepEqual(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get(), audits);
      db.prepare(restore).run(fixId);
      assert.deepEqual(await readAll(), before);
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});


test("human review and planning decisions recheck ownership in the write transaction", async () => {
  const db = createFixture(false, false);
  seed(db);
  const d1 = state.env.DB as { batch: (statements: unknown[]) => Promise<unknown> };
  const originalBatch = d1.batch.bind(d1);
  const scanId = "review-scan-a";
  const payload = { scanId, findingId: "review-finding-a" };
  const staff = { userId: "staff-owner-race", email: "owner-race@example.test",
    displayName: "Staff", fullName: "Review Staff" };
  const owner = db.prepare("UPDATE organizations SET owner_user_id=? WHERE id='review-org-a'");
  let injected = false;
  const transferBeforeBatch = () => {
    injected = false;
    d1.batch = async (statements) => {
      injected = true;
      owner.run(userB.userId);
      return originalBatch(statements);
    };
  };
  try {
    db.exec("INSERT INTO users (id,email) VALUES ('target-test-b','b@example.test')");
    transferBeforeBatch();
    assert.equal((await requestReview(request(payload))).status, 404);
    assert.equal(injected, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fixes").get()?.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 0);
    d1.batch = originalBatch;
    owner.run(userA.userId);
    assert.equal((await requestReview(request(payload))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    const drafted = await saveProposal(proposalRequest({
      fixId: "review_review-finding-a",
      scope: "Service page metadata",
      proposedText: "Draft a clear description based on the stored evidence.",
      rationale: "The saved finding identifies missing useful metadata.",
      rollbackPlan: "Restore the verified original metadata from backup.",
    }));
    assert.equal(drafted.status, 201);
    const { proposal } = await drafted.json() as { proposal: { id: string } };
    state.user = userA;
    const decision = { scanId, proposalId: proposal.id, decision: "accepted_for_planning" };
    transferBeforeBatch();
    assert.equal((await decideOnProposal(decisionRequest(decision))).status, 409);
    assert.equal(injected, true);
    assert.deepEqual(await listFixReviewRequests(userA.userId, scanId), []);
    assert.deepEqual(await listFixProposalHistoryForScan(userA.userId, scanId), []);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_decisions").get()?.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 2);
    assert.equal(db.prepare("SELECT status FROM fixes").get()?.status, "proposal_ready");
    d1.batch = originalBatch;
    owner.run(userA.userId);
    assert.equal((await decideOnProposal(decisionRequest(decision))).status, 201);
    assert.equal((await listFixProposalHistoryForScan(userA.userId, scanId))[0]?.decision, "accepted_for_planning");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 3);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
    assert.equal(db.prepare("SELECT approved_at FROM fixes").get()?.approved_at, null);
  } finally {
    d1.batch = originalBatch;
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});

test("review intake rejects inconsistent site targets before creation and on replay", async () => {
  const db = createFixture(false, false);
  seed(db);
  const payload = { scanId: "review-scan-a", findingId: "review-finding-a" };
  const fixId = "review_review-finding-a";
  const d1 = state.env.DB as { batch: (statements: unknown[]) => Promise<unknown> };
  const originalBatch = d1.batch.bind(d1);
  try {
    db.exec(`
      INSERT INTO users (id,email) VALUES ('target-test-b','b@example.test');
      INSERT INTO organizations (id,name,owner_user_id)
        VALUES ('review-org-b','Other Organization','target-test-b');
      INSERT INTO sites (id,organization_id,host,normalized_url,display_name)
        VALUES ('review-site-other','review-org-a','other.test','https://other.test','Other'),
               ('review-site-foreign','review-org-b','foreign.test','https://foreign.test','Foreign');
    `);
    // Change the scan after the report authorization but before the write batch.
    let injected = false;
    d1.batch = async (statements) => {
      injected = true;
      db.exec("UPDATE scans SET site_id = 'review-site-foreign' WHERE id = 'review-scan-a'");
      return originalBatch(statements);
    };
    assert.equal((await requestReview(request(payload))).status, 404);
    assert.equal(injected, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fixes").get()?.n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 0);
    d1.batch = originalBatch;
    db.exec("UPDATE scans SET site_id = 'review-site-a' WHERE id = 'review-scan-a'");
    assert.equal((await requestReview(request(payload))).status, 201);

    // An existing request with independently valid but inconsistent foreign keys
    // must not be acknowledged as a successful replay.
    for (const siteId of ["review-site-other", "review-site-foreign"]) {
      db.prepare("UPDATE fixes SET site_id = ? WHERE id = ?").run(siteId, fixId);
      const before = db.prepare("SELECT * FROM fixes WHERE id = ?").get(fixId);
      assert.equal((await requestReview(request(payload))).status, 404);
      assert.deepEqual(db.prepare("SELECT * FROM fixes WHERE id = ?").get(fixId), before);
    }
    db.prepare("UPDATE fixes SET site_id = 'review-site-a' WHERE id = ?").run(fixId);
    assert.equal((await requestReview(request(payload))).status, 200);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fixes").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    d1.batch = originalBatch;
    db.close();
  }
});

test("review and decision replays recheck subscription expiry after initial authorization", async () => {
  const db = createFixture(false, false);
  seed(db);
  const scanId = "review-scan-a";
  const review = { scanId, findingId: "review-finding-a" };
  const staff = { userId: "staff-replay-expiry", email: "replay-expiry@example.test",
    displayName: "Staff", fullName: "Review Staff" };
  const d1 = state.env.DB as { batch: (statements: unknown[]) => Promise<unknown> };
  const originalBatch = d1.batch.bind(d1);
  const setExpiry = db.prepare("UPDATE subscriptions SET current_period_end = ? WHERE id = 'review-paid-a'");
  let injected = false;
  const expireBeforeBatch = () => {
    injected = false;
    d1.batch = async (statements) => {
      injected = true;
      setExpiry.run("2000-01-01T00:00:00Z");
      return originalBatch(statements);
    };
  };
  const renew = () => {
    d1.batch = originalBatch;
    setExpiry.run("2099-01-01T00:00:00Z");
  };
  try {
    assert.equal((await requestReview(request(review))).status, 201);
    state.env.RECOMVIA_ADMIN_USER_ID = staff.userId;
    state.user = staff;
    const drafted = await saveProposal(proposalRequest({
      fixId: "review_review-finding-a", scope: "Service page metadata",
      proposedText: "Draft a clear description based on the stored evidence.",
      rationale: "The saved finding identifies missing useful metadata.",
      rollbackPlan: "Restore the verified original metadata from backup.",
    }));
    assert.equal(drafted.status, 201);
    const { proposal } = await drafted.json() as { proposal: { id: string } };
    state.user = userA;
    const decision = { scanId, proposalId: proposal.id, decision: "accepted_for_planning", comment: "موافقة للتخطيط فقط" };
    assert.equal((await decideOnProposal(decisionRequest(decision))).status, 201);
    const savedFix = db.prepare("SELECT * FROM fixes").get();
    const savedDecision = db.prepare("SELECT * FROM fix_proposal_decisions").get();

    expireBeforeBatch();
    const reviewReplay = await requestReview(request(review));
    assert.equal(injected, true);
    assert.equal(reviewReplay.status, 404);
    assert.deepEqual(await reviewReplay.json(), { code: "not_found" });
    renew();
    assert.equal((await requestReview(request(review))).status, 200);

    expireBeforeBatch();
    const decisionReplay = await decideOnProposal(decisionRequest(decision));
    assert.equal(injected, true);
    assert.equal(decisionReplay.status, 409);
    assert.deepEqual(await decisionReplay.json(), { code: "proposal_changed" });
    renew();
    assert.equal((await decideOnProposal(decisionRequest(decision))).status, 200);

    assert.deepEqual(db.prepare("SELECT * FROM fixes").get(), savedFix);
    assert.deepEqual(db.prepare("SELECT * FROM fix_proposal_decisions").get(), savedDecision);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fixes").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM fix_proposal_decisions").get()?.n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 3);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM credit_ledger").get()?.n, 0);
  } finally {
    d1.batch = originalBatch;
    delete state.env.RECOMVIA_ADMIN_USER_ID;
    db.close();
  }
});
