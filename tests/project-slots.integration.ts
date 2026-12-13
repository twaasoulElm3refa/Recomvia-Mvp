import assert from "node:assert/strict";
import test from "node:test";
import { createFixture, state, userA, userB } from "./target-runtime-fixture";
import { listProjectSlotsForUser, renameProjectSlot } from "../db/project-slots";
import {
  ensureWorkspace, getMonitoringWorkspace, getScanForUser, getLatestScanForUser,
  getReportForUser, getLatestReportForUser, getLatestWebsiteReportForUser,
  getLatestScanSummaryForUser, listScansForUser, listDashboardScansForUser,
} from "../db/product";
import { POST as rename } from "../app/api/projects/rename/route";

function request(body: unknown, origin = "https://recomvia.test") {
  return new Request("https://recomvia.test/api/projects/rename", {
    method: "POST", headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify(body),
  });
}
function seedProjects(db: ReturnType<typeof createFixture>) {
  db.exec(`
    INSERT INTO subscription_projects (id, organization_id, project_key, display_name, created_at)
    VALUES
      ('project-one','org-target-test-a','topic:first-topic','First topic','2026-11-01 12:00:00'),
      ('project-two','org-target-test-a','entity:second-topic','Second project','2026-11-02 12:00:00'),
      ('project-three','org-target-test-a','website:third.example','Third project','2026-11-03 12:00:00');
    INSERT INTO scans
      (id,organization_id,requested_by_user_id,scan_kind,methodology_version,
       language,country,source_url,cache_key,project_key,status)
    VALUES ('slot-scan-one','org-target-test-a','target-test-a','entity_visibility',
      'entity-visibility-v1','en','Global','','project-cache','topic:first-topic','completed');
  `);
}

test("slot summaries respect original allocation order and plan downgrade limits", async () => {
  const db = createFixture();
  try {
    seedProjects(db);
    const essential = await listProjectSlotsForUser(userA, 1, true);
    assert.deepEqual(essential.map((slot) => slot.withinPlanLimit), [true, false, false]);
    assert.deepEqual(essential.map((slot) => slot.canRename), [true, true, true]);
    assert.equal(essential[0].latestScanId, "slot-scan-one");
    assert.equal(essential[0].completedScans, 1);
    const pro = await listProjectSlotsForUser(userA, 3, true);
    assert.deepEqual(pro.map((slot) => slot.withinPlanLimit), [true, true, true]);
    const expired = await listProjectSlotsForUser(userA, 3, false);
    assert.deepEqual(expired.map((slot) => slot.withinPlanLimit), [false, false, false]);
  } finally {
    db.close();
  }
});

test("owner can rename project display label without changing project identity or quota", async () => {
  const db = createFixture();
  try {
    seedProjects(db);
    const body = { projectId: "project-one", expectedName: "First topic", displayName: "Customer's market research" };
    const response = await rename(request(body));
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      projectId: "project-one", displayName: "Customer's market research",
      changed: true, projectKeyUnchanged: true, quotasReset: false,
    });
    const record = db.prepare("SELECT project_key,display_name FROM subscription_projects WHERE id='project-one'").get();
    assert.equal(record?.project_key, "topic:first-topic");
    assert.equal(record?.display_name, "Customer's market research");
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM subscription_projects").get()?.total, 3);
    assert.equal(db.prepare("SELECT project_key FROM scans WHERE id='slot-scan-one'").get()?.project_key, "topic:first-topic");
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE action='project_label_renamed'").get()?.total, 1);

    const conflict = await rename(request({ ...body, displayName: "Overwrite from stale window" }));
    assert.equal(conflict.status, 409);
    assert.equal(db.prepare("SELECT display_name FROM subscription_projects WHERE id='project-one'").get()?.display_name, "Customer's market research");
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get()?.total, 1);
    const noop = await rename(request({ projectId: "project-one", expectedName: "Customer's market research", displayName: "Customer's market research" }));
    assert.equal(noop.status, 200);
    const noopBody = await noop.json() as { changed: boolean };
    assert.equal(noopBody.changed, false);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get()?.total, 1);
  } finally {
    db.close();
  }
});

test("project rename rolls back the label if the audit insert fails", async () => {
  const db = createFixture();
  try {
    seedProjects(db);
    db.exec(`
      CREATE TRIGGER reject_rename_audit BEFORE INSERT ON audit_logs
      WHEN NEW.action = 'project_label_renamed'
      BEGIN SELECT RAISE(ABORT, 'audit unavailable'); END;
    `);
    const body = { projectId: "project-one", expectedName: "First topic", displayName: "مشروع جديد" };
    const failed = await rename(request(body));
    assert.equal(failed.status, 503);
    assert.deepEqual(await failed.json(), { code: "temporarily_unavailable" });
    assert.equal(db.prepare("SELECT display_name FROM subscription_projects WHERE id='project-one'").get()?.display_name, "First topic");
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get()?.total, 0);
    db.exec("DROP TRIGGER reject_rename_audit");
    const recovered = await rename(request(body));
    assert.equal(recovered.status, 200);
    assert.equal(db.prepare("SELECT display_name FROM subscription_projects WHERE id='project-one'").get()?.display_name, body.displayName);
    const audit = db.prepare("SELECT organization_id, actor_user_id, target_id, metadata_json FROM audit_logs WHERE action='project_label_renamed'").get();
    assert.equal(audit?.organization_id, "org-target-test-a");
    assert.equal(audit?.actor_user_id, userA.userId);
    assert.equal(audit?.target_id, body.projectId);
    assert.deepEqual(JSON.parse(String(audit?.metadata_json)), {
      oldName: body.expectedName, newName: body.displayName, projectKeyUnchanged: true, quotasReset: false,
    });
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get()?.total, 1);
    assert.equal(db.prepare("SELECT project_key FROM scans WHERE id='slot-scan-one'").get()?.project_key, "topic:first-topic");
  } finally {
    db.close();
  }
});

test("a project rename that loses the guarded update never appends an audit event", async () => {
  const db = createFixture();
  const runtime = state.env.DB as { batch: (statements: unknown[]) => Promise<unknown> };
  const originalBatch = runtime.batch.bind(runtime);
  try {
    seedProjects(db);
    runtime.batch = async (statements) => {
      db.exec("UPDATE subscription_projects SET display_name='Concurrent label' WHERE id='project-one'");
      return originalBatch(statements);
    };
    await assert.rejects(renameProjectSlot(userA, "project-one", "First topic", "Stale label"), /conflict/);
    assert.equal(db.prepare("SELECT display_name FROM subscription_projects WHERE id='project-one'").get()?.display_name, "Concurrent label");
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get()?.total, 0);
    runtime.batch = originalBatch;
    assert.equal((await renameProjectSlot(userA, "project-one", "Concurrent label", "Confirmed label")).changed, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get()?.total, 1);
    assert.equal(db.prepare("SELECT display_name FROM subscription_projects WHERE id='project-one'").get()?.display_name, "Confirmed label");
  } finally {
    runtime.batch = originalBatch;
    db.close();
  }
});

test("viewer may see authorized organization slots but cannot rename them", async () => {
  const db = createFixture();
  try {
    seedProjects(db);
    db.exec(`
      INSERT INTO users (id,email,display_name) VALUES ('target-test-b','b@example.test','B');
      INSERT INTO organization_members (organization_id,user_id,role)
        VALUES ('org-target-test-a','target-test-b','viewer');
    `);
    state.user = userB;
    const slots = await listProjectSlotsForUser(userB, 1, true);
    assert.equal(slots.length, 3);
    assert.ok(slots.every((row) => !row.canRename));
    const response = await rename(request({ projectId: "project-one", expectedName: "First topic", displayName: "Forbidden" }));
    assert.equal(response.status, 403);
    assert.equal(db.prepare("SELECT display_name FROM subscription_projects WHERE id='project-one'").get()?.display_name, "First topic");
  } finally {
    db.close();
  }
});

test("foreign project and malformed or cross-origin requests never alter any label", async () => {
  const db = createFixture();
  try {
    seedProjects(db);
    const original = { projectId: "project-one", expectedName: "First topic", displayName: "Unauthorized edit" };
    assert.equal((await rename(request(original, "https://evil.example"))).status, 403);
    assert.equal((await rename(request(null))).status, 400);
    assert.equal((await rename(request({ ...original, displayName: "X" }))).status, 400);
    state.user = userB;
    assert.equal((await rename(request(original))).status, 404);
    state.user = null;
    assert.equal((await rename(request(original))).status, 401);
    assert.equal(db.prepare("SELECT display_name FROM subscription_projects WHERE id='project-one'").get()?.display_name, "First topic");
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get()?.total, 0);
  } finally {
    db.close();
  }
});

test("latest project report remains the newest completed scan after failed or incomplete attempts", async () => {
  const db = createFixture();
  try {
    seedProjects(db);
    db.exec(`
      UPDATE scans SET created_at='2026-11-01 12:00:00' WHERE id='slot-scan-one';
      INSERT INTO scans
        (id,organization_id,requested_by_user_id,scan_kind,methodology_version,
         language,country,source_url,cache_key,project_key,status,created_at)
      VALUES
        ('slot-failed','org-target-test-a','target-test-a','entity_visibility',
         'entity-visibility-v1','en','Global','','failed-cache','topic:first-topic','failed','2026-11-02 12:00:00'),
        ('slot-incomplete','org-target-test-a','target-test-a','entity_visibility',
         'entity-visibility-v1','en','Global','','incomplete-cache','topic:first-topic','awaiting_identity','2026-11-03 12:00:00'),
        ('slot-second-failed','org-target-test-a','target-test-a','entity_visibility',
         'entity-visibility-v1','en','Global','','second-failed-cache','entity:second-topic','failed','2026-11-04 12:00:00');
    `);
    const slots = await listProjectSlotsForUser(userA, 3, true);
    assert.equal(slots[0].latestScanId, "slot-scan-one");
    assert.equal(slots[0].completedScans, 1);
    assert.equal(slots[1].latestScanId, null, "a failed-only project has no completed report");
    assert.equal(slots[1].completedScans, 0);
    assert.equal(slots[2].latestScanId, null);

    // A later successful attempt becomes the latest report without deleting history.
    db.exec("UPDATE scans SET status='completed' WHERE id='slot-incomplete'");
    const recovered = await listProjectSlotsForUser(userA, 3, true);
    assert.equal(recovered[0].latestScanId, "slot-incomplete");
    assert.equal(recovered[0].completedScans, 2);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM scans").get()?.total, 4);
  } finally {
    db.close();
  }
});

test("colliding legacy workspace IDs cannot grant another identity owner access", async () => {
  const db = createFixture();
  try {
    const owner = await ensureWorkspace(userB);
    db.prepare(`
      INSERT INTO subscription_projects (id, organization_id, project_key, display_name)
      VALUES ('private-project', ?, 'topic:private', 'Private project')
    `).run(owner.organizationId);
    const collision = {
      ...userB,
      userId: "target.test.b",
      email: "collision@example.test",
    };
    await assert.rejects(ensureWorkspace(collision), /Workspace provisioning conflict/);
    await assert.rejects(listProjectSlotsForUser(collision, 3, true), /Workspace provisioning conflict/);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM organization_members WHERE user_id=?")
      .get(collision.userId)?.total, 0);
    assert.equal(db.prepare("SELECT owner_user_id FROM organizations WHERE id=?")
      .get(owner.organizationId)?.owner_user_id, userB.userId);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM organizations").get()?.total, 2);
    assert.equal((await ensureWorkspace(userB)).organizationId, owner.organizationId);
    assert.equal((await listProjectSlotsForUser(userB, 1, true))[0].id, "private-project");
  } finally {
    db.close();
  }
});

test("legacy inconsistent owner membership cannot expose another workspace or reports", async () => {
  const db = createFixture();
  try {
    seedProjects(db);
    db.exec(`
      INSERT INTO users (id,email,display_name) VALUES
        ('target-test-b','b@example.test','Tester B'),
        ('legitimate-viewer','viewer@example.test','Viewer');
      INSERT INTO organization_members (organization_id,user_id,role) VALUES
        ('org-target-test-a','target-test-b','owner'),
        ('org-target-test-a','legitimate-viewer','viewer');
      UPDATE scans SET readiness_score=77 WHERE id='slot-scan-one';
    `);
    const organizationId = "org-target-test-a";
    assert.equal(await getMonitoringWorkspace(userB, organizationId), null);
    assert.notEqual((await ensureWorkspace(userB)).organizationId, organizationId);
    assert.deepEqual(await listProjectSlotsForUser(userB, 3, true), []);
    assert.equal(await getScanForUser(userB.userId, "slot-scan-one"), null);
    assert.equal(await getLatestScanForUser(userB.userId), null);
    assert.equal(await getReportForUser(userB.userId, "slot-scan-one"), null);
    assert.equal(await getLatestReportForUser(userB.userId), null);
    assert.equal(await getLatestWebsiteReportForUser(userB.userId), null);
    assert.equal(await getLatestScanSummaryForUser(userB.userId), null);
    assert.deepEqual(await listScansForUser(userB.userId), []);
    assert.deepEqual(await listDashboardScansForUser(userB.userId), []);

    // Legitimate owners and non-owner members keep access. Preserve the
    // inconsistent historical row for a separate, explicitly approved audit.
    assert.equal((await ensureWorkspace(userA)).organizationId, organizationId);
    assert.equal((await getMonitoringWorkspace(userA, organizationId))?.organizationId, organizationId);
    assert.equal((await getReportForUser(userA.userId, "slot-scan-one"))?.scan.id, "slot-scan-one");
    const viewer = { userId: "legitimate-viewer", email: "viewer@example.test", fullName: "Viewer", displayName: "Viewer" };
    assert.equal((await ensureWorkspace(viewer)).organizationId, organizationId);
    assert.equal((await getReportForUser(viewer.userId, "slot-scan-one"))?.scan.id, "slot-scan-one");
    assert.equal((await listScansForUser(viewer.userId))[0]?.id, "slot-scan-one");
    assert.equal((await listDashboardScansForUser(viewer.userId))[0]?.id, "slot-scan-one");
    assert.equal(db.prepare("SELECT role FROM organization_members WHERE organization_id=? AND user_id=?")
      .get(organizationId, userB.userId)?.role, "owner");
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM scans").get()?.total, 1);
  } finally {
    db.close();
  }
});

test("project slot reads and label writes recheck ownership after workspace resolution", async () => {
  const db = createFixture();
  try {
    seedProjects(db);
    await ensureWorkspace(userB);
    const runtime = state.env.DB as { prepare: (query: string) => unknown };
    const prepare = runtime.prepare.bind(runtime);
    let intercept = "";
    const changeOwner = (userId: string) => db.prepare(
      "UPDATE organizations SET owner_user_id=? WHERE id='org-target-test-a'",
    ).run(userId);
    runtime.prepare = (query: string) => {
      if (intercept && query.includes(intercept)) {
        intercept = "";
        changeOwner(userB.userId);
      }
      return prepare(query);
    };

    intercept = "FROM subscription_projects p";
    assert.deepEqual(await listProjectSlotsForUser(userA, 1, true), []);
    assert.equal(intercept, "");
    changeOwner(userA.userId);

    intercept = "FROM subscription_projects p";
    await assert.rejects(renameProjectSlot(userA, "project-one", "First topic", "Blocked"), /not_found/);
    assert.equal(intercept, "");
    changeOwner(userA.userId);

    intercept = "UPDATE subscription_projects SET display_name";
    await assert.rejects(renameProjectSlot(userA, "project-one", "First topic", "Blocked"), /conflict/);
    assert.equal(intercept, "");
    assert.equal(db.prepare("SELECT display_name FROM subscription_projects WHERE id='project-one'").get()?.display_name, "First topic");
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get()?.total, 0);

    changeOwner(userA.userId);
    assert.equal((await listProjectSlotsForUser(userA, 1, true))[0]?.canRename, true);
    assert.equal((await renameProjectSlot(userA, "project-one", "First topic", "Restored")).changed, true);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get()?.total, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM subscription_projects").get()?.total, 3);
    assert.equal(db.prepare("SELECT COUNT(*) AS total FROM scans").get()?.total, 1);
  } finally {
    db.close();
  }
});


test("dashboard history uses one bounded query and preserves authorized legacy and pending rows", async () => {
  const db = createFixture();
  try {
    seedProjects(db);
    db.exec(`
      UPDATE scans SET created_at='2026-11-01 12:00:00', readiness_score=77 WHERE id='slot-scan-one';
      INSERT INTO analysis_targets (id,organization_id,target_key,kind,input,display_name)
        VALUES ('history-target','org-target-test-a','history-target','brand','Example','Example');
      INSERT INTO scans
        (id,organization_id,target_id,requested_by_user_id,scan_kind,methodology_version,
         language,country,source_url,cache_key,status,created_at)
      VALUES ('history-pending','org-target-test-a','history-target','target-test-a','entity_visibility',
        'entity-visibility-v1','en','Global','','pending-cache','awaiting_identity','2026-11-02 12:00:00');
    `);
    const runtime = state.env.DB as { prepare: (query: string) => unknown };
    const prepare = runtime.prepare.bind(runtime);
    const queries: string[] = [];
    runtime.prepare = (query: string) => {
      queries.push(query);
      return prepare(query);
    };
    const rows = await listDashboardScansForUser(userA.userId);
    assert.equal(queries.length, 1);
    assert.doesNotMatch(queries[0], /scan_findings|category_scores/i);
    assert.deepEqual(rows.map((row) => row.id), ["history-pending", "slot-scan-one"]);
    assert.deepEqual(rows[0].target, { kind: "brand", name: "Example" });
    assert.equal(rows[0].status, "awaiting_identity");
    assert.equal(rows[1].target, null);
    assert.equal(rows[1].readinessScore, 77);
    for (const row of rows) assert.deepEqual(Object.keys(row).sort(), [
      "actualVisibilityScore", "createdAt", "displayName", "id", "readinessScore", "status", "target",
    ]);
    assert.deepEqual((await listDashboardScansForUser(userA.userId, 1)).map((row) => row.id), ["history-pending"]);
    assert.deepEqual(await listDashboardScansForUser(userB.userId), []);
    const full = await listScansForUser(userA.userId);
    assert.equal(full.length, 2);
    assert.ok("categoryScores" in full[0], "public summary contract is unchanged");
  } finally {
    db.close();
  }
});
