import assert from "node:assert/strict";
import test from "node:test";
import { POST } from "../app/api/monitoring/control/route";
import { ensureWorkspace } from "../db/product";
import { claimMonitoringJob, releaseMonitoringJob, scheduleMonitoring } from "../db/analysis";
import { listMonitoringSchedulesForUser, setMonitoringScheduleState } from "../db/monitoring-controls";
import { analysisPolicy, analysisProjectKey } from "../lib/analysis-policy";
import { createFixture, state, userA, userB } from "./target-runtime-fixture";

const input = {
  kind: "brand" as const,
  input: "Example Brand",
  language: "en" as const,
  context: "",
  websiteUrl: null,
};
const target = {
  kind: "brand" as const, name: "Example Brand", input: "Example Brand",
  websiteUrl: null, aliases: [], category: "Business services",
  language: "en", country: "Global", identityConfirmed: true,
};
const id = "monitor-safe-test";

function request(action: string, scheduleId: string = id, origin = "https://recomvia.test") {
  return new Request("https://recomvia.test/api/monitoring/control", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin },
    body: JSON.stringify({ action, scheduleId }),
  });
}

async function seed(paid = true) {
  const sqlite = createFixture(false, false);
  state.user = userA;
  const workspace = await ensureWorkspace(userA);
  if (paid) {
    sqlite.prepare(`
      INSERT INTO subscriptions (id,organization_id,plan,status,current_period_end)
      VALUES ('monitor-sub',?,'essential','active','2099-01-01T00:00:00.000Z')
    `).run(workspace.organizationId);
  }
  sqlite.prepare(`
    INSERT INTO monitoring_schedules
      (id,organization_id,user_id,project_key,input_json,target_json,next_run_at,state)
    VALUES (?,?,?,?,?,?,datetime('now','-2 days'),'active')
  `).run(id, workspace.organizationId, userA.userId,
    analysisProjectKey(input), JSON.stringify(input), JSON.stringify(target));
  return { sqlite, workspace };
}

test("customer pause and resume are isolated, audited and never trigger an AI scan", async () => {
  const { sqlite } = await seed();
  try {
    const schedules = await listMonitoringSchedulesForUser(userA.userId);
    assert.equal(schedules.length, 1);
    assert.equal(schedules[0].targetName, "Example Brand");
    assert.equal(schedules[0].state, "active");
    assert.deepEqual(await listMonitoringSchedulesForUser(userB.userId), []);

    const paused = await POST(request("pause"));
    assert.equal(paused.status, 200);
    const pausedBody = await paused.json() as { scheduleId: string; state: string; scanStarted: boolean; changed: boolean };
    assert.deepEqual([pausedBody.scheduleId, pausedBody.state, pausedBody.scanStarted, pausedBody.changed], [id, "paused", false, true]);
    assert.equal((await claimMonitoringJob()), null);
    assert.equal((await POST(request("pause"))).status, 200);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 1);

    const resumed = await POST(request("resume"));
    assert.equal(resumed.status, 200);
    const resumedBody = await resumed.json() as { state: string; nextRunAt: string; scanStarted: boolean };
    assert.equal(resumedBody.state, "active");
    assert.equal(resumedBody.scanStarted, false);
    assert.ok(Date.parse(resumedBody.nextRunAt.replace(" ", "T") + "Z") > Date.now());
    assert.equal((await claimMonitoringJob()), null);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 2);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
  } finally {
    sqlite.close();
  }
});

test("manual analysis refresh does not override a customer's paused schedule", async () => {
  const { sqlite, workspace } = await seed();
  try {
    assert.equal((await POST(request("pause"))).status, 200);
    sqlite.prepare(`
      INSERT INTO scans
        (id,organization_id,site_id,requested_by_user_id,status,scan_kind,
         methodology_version,language,country,source_url,cache_key,project_key)
      VALUES ('monitor-manual-scan',?,NULL,?,'completed','entity_visibility',
              'entity-visibility-v1','en','Global','','monitor-cache',?)
    `).run(workspace.organizationId, userA.userId, analysisProjectKey(input));
    const saved = sqlite.prepare("SELECT * FROM monitoring_schedules WHERE id = ?").get(id);
    await assert.rejects(
      scheduleMonitoring(workspace, "monitor-manual-scan", { ...input, input: "Different brand" }, target, analysisPolicy("essential")),
      /monitoring_scan_unavailable/,
    );
    assert.deepEqual(sqlite.prepare("SELECT * FROM monitoring_schedules WHERE id = ?").get(id), saved);
    await scheduleMonitoring(workspace, "monitor-manual-scan", input, target, analysisPolicy("essential"));
    const row = sqlite.prepare("SELECT state, last_scan_id AS lastScanId FROM monitoring_schedules WHERE id = ?").get(id);
    assert.equal(row?.state, "paused");
    assert.equal(row?.lastScanId, "monitor-manual-scan");
    assert.equal((await claimMonitoringJob()), null);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
  } finally {
    sqlite.close();
  }
});

test("an expired account can pause but not resume and cannot edit another account", async () => {
  const { sqlite } = await seed(false);
  try {
    assert.equal((await POST(request("pause", id, "https://evil.example"))).status, 403);
    assert.equal((await POST(request("remove"))).status, 400);
    assert.equal((await POST(request("pause"))).status, 200);
    const denied = await POST(request("resume"));
    assert.equal(denied.status, 403);
    assert.equal((await denied.json() as { code: string }).code, "subscription_required");
    assert.equal(sqlite.prepare("SELECT state FROM monitoring_schedules WHERE id = ?").get(id)?.state, "paused");
    state.user = userB;
    assert.equal((await POST(request("pause"))).status, 404);
    state.user = null;
    assert.equal((await POST(request("pause"))).status, 401);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 1);
  } finally {
    sqlite.close();
  }
});

test("a monitoring control that loses the guarded update cannot append a duplicate audit event", async () => {
  const { sqlite } = await seed();
  const db = state.env.DB as { batch: (statements: unknown[]) => Promise<unknown> };
  const originalBatch = db.batch.bind(db);
  try {
    // Simulate a different request committing the pause after this request's
    // initial read but before its transaction starts.
    db.batch = async (statements) => {
      sqlite.prepare("UPDATE monitoring_schedules SET state = 'paused' WHERE id = ?").run(id);
      return originalBatch(statements);
    };
    await assert.rejects(setMonitoringScheduleState(userA.userId, id, "pause"), /not_found/);
    assert.equal(sqlite.prepare("SELECT state FROM monitoring_schedules WHERE id = ?").get(id)?.state, "paused");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 0);
    db.batch = originalBatch;
    // A subsequent genuine state change must still write its audit event.
    assert.equal((await setMonitoringScheduleState(userA.userId, id, "resume")).changed, true);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 1);
  } finally {
    db.batch = originalBatch;
    sqlite.close();
  }
});


test("resume never recreates a revoked membership or provisions an unknown account", async () => {
  const { sqlite, workspace } = await seed();
  try {
    assert.equal((await POST(request("pause"))).status, 200);
    sqlite.prepare("DELETE FROM organization_members WHERE organization_id = ? AND user_id = ?")
      .run(workspace.organizationId, userA.userId);
    const denied = await POST(request("resume"));
    assert.equal(denied.status, 404);
    assert.deepEqual(await denied.json(), { code: "not_found" });
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM organization_members").get()?.n, 0);
    state.user = userB;
    assert.equal((await POST(request("resume"))).status, 404);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM users").get()?.n, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM organizations").get()?.n, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 1);
    assert.equal(sqlite.prepare("SELECT state FROM monitoring_schedules WHERE id = ?").get(id)?.state, "paused");
    sqlite.prepare("INSERT INTO organization_members (organization_id,user_id,role) VALUES (?,?,'owner')")
      .run(workspace.organizationId, userA.userId);
    state.user = userA;
    assert.equal((await POST(request("resume"))).status, 200);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
  } finally {
    sqlite.close();
  }
});


test("an already active resume rechecks membership, subscription and state after entitlement lookup", async () => {
  for (const race of ["membership", "subscription", "state", "fresh_date"] as const) {
    const { sqlite, workspace } = await seed();
    const db = state.env.DB as { prepare: (query: string) => { all: () => Promise<unknown> } };
    const originalPrepare = db.prepare.bind(db);
    let injected = false;
    try {
      db.prepare = (query) => {
        const statement = originalPrepare(query);
        if (query.includes("SELECT id, plan, status, current_period_end") && !injected) {
          const originalAll = statement.all.bind(statement);
          statement.all = async () => {
            const result = await originalAll();
            injected = true;
            if (race === "membership") {
              sqlite.prepare("DELETE FROM organization_members WHERE organization_id = ? AND user_id = ?")
                .run(workspace.organizationId, userA.userId);
            } else if (race === "subscription") {
              sqlite.prepare("UPDATE subscriptions SET current_period_end = datetime('now','-1 day') WHERE id = 'monitor-sub'").run();
            } else if (race === "state") {
              sqlite.prepare("UPDATE monitoring_schedules SET state = 'paused' WHERE id = ?").run(id);
            } else {
              sqlite.prepare("UPDATE monitoring_schedules SET next_run_at = '2098-01-01 00:00:00' WHERE id = ?").run(id);
            }
            return result;
          };
        }
        return statement;
      };
      const response = await POST(request("resume"));
      assert.equal(injected, true, race);
      if (race === "fresh_date") {
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          scheduleId: id, state: "active", nextRunAt: "2098-01-01 00:00:00", changed: false, scanStarted: false,
        });
      } else {
        assert.equal(response.status, 404, race);
        assert.deepEqual(await response.json(), { code: "not_found" });
      }
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 0);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
      db.prepare = originalPrepare;
      if (race === "membership") {
        sqlite.prepare("INSERT INTO organization_members (organization_id,user_id,role) VALUES (?,?,'owner')")
          .run(workspace.organizationId, userA.userId);
      } else if (race === "subscription") {
        sqlite.prepare("UPDATE subscriptions SET current_period_end = '2099-01-01T00:00:00.000Z' WHERE id = 'monitor-sub'").run();
      }
      const recovered = await POST(request("resume"));
      assert.equal(recovered.status, 200, race);
      assert.equal((await recovered.json() as { scanStarted: boolean }).scanStarted, false);
    } finally {
      db.prepare = originalPrepare;
      sqlite.close();
    }
  }
});

test("a committed resume revalidates authorization and state before returning private schedule data", async () => {
  for (const race of ["membership", "subscription", "state", "fresh_date"] as const) {
    const { sqlite, workspace } = await seed();
    const db = state.env.DB as { batch: (statements: unknown[]) => Promise<unknown> };
    const originalBatch = db.batch.bind(db);
    let injected = false;
    try {
      sqlite.prepare("UPDATE monitoring_schedules SET state = 'paused' WHERE id = ?").run(id);
      db.batch = async (statements) => {
        const result = await originalBatch(statements);
        injected = true;
        if (race === "membership") {
          sqlite.prepare("DELETE FROM organization_members WHERE organization_id = ? AND user_id = ?")
            .run(workspace.organizationId, userA.userId);
        } else if (race === "subscription") {
          sqlite.prepare("UPDATE subscriptions SET current_period_end = datetime('now','-1 day') WHERE id = 'monitor-sub'").run();
        } else if (race === "state") {
          sqlite.prepare("UPDATE monitoring_schedules SET state = 'paused' WHERE id = ?").run(id);
        } else {
          sqlite.prepare("UPDATE monitoring_schedules SET next_run_at = '2098-02-01 00:00:00' WHERE id = ?").run(id);
        }
        return result;
      };
      const response = await POST(request("resume"));
      assert.equal(injected, true, race);
      assert.equal(response.headers.get("cache-control"), "no-store");
      if (race === "fresh_date") {
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          scheduleId: id, state: "active", nextRunAt: "2098-02-01 00:00:00", changed: true, scanStarted: false,
        });
      } else {
        assert.equal(response.status, 404, race);
        assert.deepEqual(await response.json(), { code: "not_found" });
      }
      // The committed state change retains its audit record even when disclosure is denied.
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 1);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
      db.batch = originalBatch;
      if (race === "membership") {
        sqlite.prepare("INSERT INTO organization_members (organization_id,user_id,role) VALUES (?,?,'owner')")
          .run(workspace.organizationId, userA.userId);
      } else if (race === "subscription") {
        sqlite.prepare("UPDATE subscriptions SET current_period_end = '2099-01-01T00:00:00.000Z' WHERE id = 'monitor-sub'").run();
      }
      const recovered = await POST(request("resume"));
      assert.equal(recovered.status, 200, race);
      assert.equal((await recovered.json() as { scanStarted: boolean }).scanStarted, false);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, race === "state" ? 2 : 1);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
    } finally {
      db.batch = originalBatch;
      sqlite.close();
    }
  }
});

test("monitoring controls cannot mutate a schedule reassigned after the authorized snapshot", async () => {
  for (const action of ["pause", "resume"] as const) {
    const { sqlite, workspace } = await seed();
    const db = state.env.DB as { batch: (statements: unknown[]) => Promise<unknown> };
    const originalBatch = db.batch.bind(db);
    const initialState = action === "pause" ? "active" : "paused";
    const otherOrg = "monitor-other-org";
    try {
      sqlite.prepare("INSERT INTO organizations (id,name,owner_user_id) VALUES (?, ?, ?)")
        .run(otherOrg, "Other workspace", userA.userId);
      sqlite.prepare("INSERT INTO organization_members (organization_id,user_id,role) VALUES (?,?,'owner')")
        .run(otherOrg, userA.userId);
      sqlite.prepare(`
        INSERT INTO subscriptions (id,organization_id,plan,status,current_period_end)
        VALUES ('monitor-other-sub',?,'essential','active','2099-01-01T00:00:00.000Z')
      `).run(otherOrg);
      sqlite.prepare("UPDATE monitoring_schedules SET state = ? WHERE id = ?").run(initialState, id);
      const before = sqlite.prepare("SELECT state, next_run_at FROM monitoring_schedules WHERE id = ?").get(id);
      let injected = false;
      db.batch = async (statements) => {
        injected = true;
        sqlite.prepare("UPDATE monitoring_schedules SET organization_id = ? WHERE id = ?").run(otherOrg, id);
        return originalBatch(statements);
      };
      const rejected = await POST(request(action));
      assert.equal(injected, true, action);
      assert.equal(rejected.status, 404, action);
      assert.deepEqual(await rejected.json(), { code: "not_found" });
      assert.deepEqual(sqlite.prepare("SELECT state, next_run_at FROM monitoring_schedules WHERE id = ?").get(id), before);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 0);
      db.batch = originalBatch;
      sqlite.prepare("UPDATE monitoring_schedules SET organization_id = ? WHERE id = ?").run(workspace.organizationId, id);
      const recovered = await POST(request(action));
      assert.equal(recovered.status, 200, action);
      assert.equal((await recovered.json() as { changed: boolean }).changed, true);
      assert.deepEqual(sqlite.prepare("SELECT organization_id FROM audit_logs").all().map((row) => row.organization_id), [
        workspace.organizationId,
      ]);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
    } finally {
      db.batch = originalBatch;
      sqlite.close();
    }
  }
});

test("monitoring list hides foreign scan references without changing saved schedules", async () => {
  const { sqlite, workspace } = await seed();
  try {
    const other = await ensureWorkspace(userB);
    const insertScan = sqlite.prepare(`
      INSERT INTO scans
        (id,organization_id,site_id,requested_by_user_id,status,scan_kind,
         methodology_version,language,country,source_url,cache_key)
      VALUES (?,?,NULL,?,'completed','entity_visibility',
              'entity-visibility-v1','en','Global','',?)
    `);
    insertScan.run("monitor-own-scan", workspace.organizationId, userA.userId, "monitor-own-cache");
    insertScan.run("monitor-foreign-scan", other.organizationId, userB.userId, "monitor-foreign-cache");
    const setLastScan = sqlite.prepare("UPDATE monitoring_schedules SET last_scan_id = ? WHERE id = ?");
    setLastScan.run("monitor-own-scan", id);
    assert.equal((await listMonitoringSchedulesForUser(userA.userId))[0]?.lastScanId, "monitor-own-scan");

    setLastScan.run("monitor-foreign-scan", id);
    const schedules = await listMonitoringSchedulesForUser(userA.userId);
    assert.equal(schedules.length, 1);
    assert.equal(schedules[0].id, id);
    assert.equal(schedules[0].lastScanId, null);
    assert.deepEqual(await listMonitoringSchedulesForUser(userB.userId), []);
    assert.equal(sqlite.prepare("SELECT last_scan_id FROM monitoring_schedules WHERE id = ?").get(id)?.last_scan_id,
      "monitor-foreign-scan");

    setLastScan.run("monitor-own-scan", id);
    assert.equal((await listMonitoringSchedulesForUser(userA.userId))[0]?.lastScanId, "monitor-own-scan");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 2);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
  } finally {
    sqlite.close();
  }
});

test("a stale monitoring lease cannot release or pause a reassigned schedule", async () => {
  for (const field of ["organization_id", "user_id"] as const) {
    const { sqlite, workspace } = await seed();
    try {
      const other = await ensureWorkspace(userB);
      const job = await claimMonitoringJob();
      assert.ok(job);
      assert.equal(job.id, id);
      const replacement = field === "organization_id" ? other.organizationId : userB.userId;
      const original = field === "organization_id" ? workspace.organizationId : userA.userId;
      sqlite.prepare(`UPDATE monitoring_schedules SET ${field} = ? WHERE id = ?`).run(replacement, id);
      const snapshot = () => sqlite.prepare(
        "SELECT state, next_run_at, last_status, lease_token, lease_until, updated_at FROM monitoring_schedules WHERE id = ?",
      ).get(id);
      const before = { ...snapshot() };
      await releaseMonitoringJob(job, "subscription_required", true);
      assert.deepEqual({ ...snapshot() }, before, field);
      sqlite.prepare(`UPDATE monitoring_schedules SET ${field} = ? WHERE id = ?`).run(original, id);
      await releaseMonitoringJob(job, "subscription_required", true);
      const after = snapshot();
      assert.equal(after?.state, "paused", field);
      assert.equal(after?.last_status, "subscription_required", field);
      assert.equal(after?.lease_token, null, field);
      assert.equal(after?.lease_until, null, field);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
    } finally {
      sqlite.close();
    }
  }
});

test("a stale monitoring outcome releases its lease without pausing or delaying a changed target", async () => {
  for (const field of ["project_key", "input_json", "target_json"] as const) {
    const { sqlite } = await seed();
    try {
      const job = await claimMonitoringJob();
      assert.ok(job);
      const replacement = field === "project_key" ? "replacement-project"
        : field === "input_json" ? JSON.stringify({ ...input, context: "New context" })
          : JSON.stringify({ ...target, name: "Updated Brand" });
      sqlite.prepare(`UPDATE monitoring_schedules SET ${field} = ? WHERE id = ?`).run(replacement, id);
      const snapshot = () => sqlite.prepare(
        "SELECT project_key, input_json, target_json, last_scan_id, state, next_run_at, last_status FROM monitoring_schedules WHERE id = ?",
      ).get(id);
      const before = { ...snapshot() };
      await releaseMonitoringJob(job, "subscription_required", true);
      assert.deepEqual({ ...snapshot() }, before, field);
      const lease = sqlite.prepare("SELECT lease_token, lease_until FROM monitoring_schedules WHERE id = ?").get(id);
      assert.equal(lease?.lease_token, null, field);
      assert.equal(lease?.lease_until, null, field);
      const fresh = await claimMonitoringJob();
      assert.ok(fresh, field);
      assert.equal(field === "project_key" ? fresh.projectKey : field === "input_json" ? fresh.inputJson : fresh.targetJson, replacement);
      assert.notEqual(fresh.leaseToken, job.leaseToken);
      await releaseMonitoringJob(fresh, "subscription_required", true);
      assert.equal(snapshot()?.state, "paused", field);
      assert.equal(snapshot()?.last_status, "subscription_required", field);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
    } finally {
      sqlite.close();
    }
  }
});

test("monitoring controls reject an inconsistent legacy owner without mutating schedules", async () => {
  const { sqlite, workspace } = await seed();
  try {
    await ensureWorkspace(userB);
    const owner = sqlite.prepare("UPDATE organizations SET owner_user_id=? WHERE id=?");
    const snapshot = () => ({ ...sqlite.prepare("SELECT state, next_run_at, updated_at FROM monitoring_schedules WHERE id=?").get(id) });
    const before = snapshot();
    owner.run(userB.userId, workspace.organizationId);
    assert.deepEqual(await listMonitoringSchedulesForUser(userA.userId), []);
    for (const action of ["pause", "resume"] as const) {
      await assert.rejects(setMonitoringScheduleState(userA.userId, id, action), /not_found/);
    }
    assert.deepEqual(snapshot(), before);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 0);
    owner.run(userA.userId, workspace.organizationId);
    assert.equal((await listMonitoringSchedulesForUser(userA.userId))[0]?.id, id);
    assert.equal((await setMonitoringScheduleState(userA.userId, id, "pause")).changed, true);
    assert.equal((await setMonitoringScheduleState(userA.userId, id, "resume")).changed, true);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 2);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
  } finally {
    sqlite.close();
  }
});

test("monitoring mutations recheck owner identity in the guarded transaction", async () => {
  for (const action of ["pause", "resume"] as const) {
    const { sqlite, workspace } = await seed();
    const db = state.env.DB as { batch: (statements: unknown[]) => Promise<unknown> };
    const originalBatch = db.batch.bind(db);
    try {
      await ensureWorkspace(userB);
      sqlite.prepare("UPDATE monitoring_schedules SET state=? WHERE id=?")
        .run(action === "pause" ? "active" : "paused", id);
      const snapshot = () => ({ ...sqlite.prepare("SELECT state, next_run_at, updated_at FROM monitoring_schedules WHERE id=?").get(id) });
      const before = snapshot();
      const owner = sqlite.prepare("UPDATE organizations SET owner_user_id=? WHERE id=?");
      let injected = false;
      db.batch = async (statements) => {
        injected = true;
        owner.run(userB.userId, workspace.organizationId);
        return originalBatch(statements);
      };
      await assert.rejects(setMonitoringScheduleState(userA.userId, id, action), /not_found/);
      assert.equal(injected, true);
      assert.deepEqual(snapshot(), before);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 0);
      db.batch = originalBatch;
      owner.run(userA.userId, workspace.organizationId);
      assert.equal((await setMonitoringScheduleState(userA.userId, id, action)).changed, true);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 1);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
    } finally {
      db.batch = originalBatch;
      sqlite.close();
    }
  }
});

test("a committed pause rejects a superseding resume without losing its audit record", async () => {
  const { sqlite } = await seed(false);
  const db = state.env.DB as { batch: (statements: unknown[]) => Promise<unknown> };
  const originalBatch = db.batch.bind(db);
  try {
    let injected = false;
    db.batch = async (statements) => {
      const result = await originalBatch(statements);
      injected = true;
      sqlite.prepare("UPDATE monitoring_schedules SET state = 'active' WHERE id = ?").run(id);
      return result;
    };
    const response = await POST(request("pause"));
    assert.equal(injected, true);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { code: "not_found" });
    assert.equal(sqlite.prepare("SELECT state FROM monitoring_schedules WHERE id = ?").get(id)?.state, "active");
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 1);
    db.batch = originalBatch;
    const retry = await POST(request("pause"));
    assert.equal(retry.status, 200);
    const body = await retry.json() as { scheduleId: string; state: string; changed: boolean; scanStarted: boolean };
    assert.deepEqual([body.scheduleId, body.state, body.changed, body.scanStarted], [id, "paused", true, false]);
    assert.equal((await POST(request("pause"))).status, 200);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 2);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
  } finally {
    db.batch = originalBatch;
    sqlite.close();
  }
});

test("duplicate and stale completions cannot reset a newer monitoring schedule", async () => {
  const { sqlite, workspace } = await seed();
  try {
    const insert = sqlite.prepare(`
      INSERT INTO scans
        (id,organization_id,site_id,requested_by_user_id,status,scan_kind,
         methodology_version,language,country,source_url,cache_key,project_key,completed_at)
      VALUES (?,?,NULL,?,'completed','entity_visibility',
              'entity-visibility-v1','en','Global','',?,?,?)
    `);
    for (const [scanId, completed] of [
      ["monitor-old", "2026-01-01 00:00:00"],
      ["monitor-new", "2026-01-02 00:00:00"],
      ["monitor-tied-new", "2026-01-02 00:00:00"],
    ]) {
      insert.run(scanId, workspace.organizationId, userA.userId, scanId, analysisProjectKey(input), completed);
    }
    const policy = analysisPolicy("essential");
    await scheduleMonitoring(workspace, "monitor-new", input, target, policy);
    sqlite.prepare(`UPDATE monitoring_schedules SET state='paused', next_run_at='2099-01-01 00:00:00',
      last_status='subscription_required', updated_at='2026-01-03 00:00:00' WHERE id=?`).run(id);
    const snapshot = () => sqlite.prepare("SELECT * FROM monitoring_schedules WHERE id=?").get(id);
    const before = snapshot();
    for (const scanId of ["monitor-new", "monitor-old"]) {
      await scheduleMonitoring(workspace, scanId, input, { ...target, name: "Stale label" }, policy);
      assert.deepEqual(snapshot(), before, scanId);
    }
    await scheduleMonitoring(workspace, "monitor-tied-new", input, target, policy);
    assert.equal(snapshot()?.last_scan_id, "monitor-tied-new");
    assert.equal(snapshot()?.state, "paused");
    assert.equal(snapshot()?.last_status, "completed");
    const latest = snapshot();
    await scheduleMonitoring(workspace, "monitor-new", input, target, policy);
    assert.deepEqual(snapshot(), latest, "earlier rowid at the same completion time");
    await assert.rejects(scheduleMonitoring(workspace, "missing-scan", input, target, policy),
      /monitoring_scan_unavailable/);
    assert.deepEqual(snapshot(), latest);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM monitoring_schedules").get()?.n, 1);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
  } finally {
    sqlite.close();
  }
});

test("late outcomes cannot overwrite the future slot chosen by customer resume", async () => {
  for (const [status, pause] of [["monitor_failed", false], ["subscription_required", true], ["completed", false]] as const) {
    const { sqlite } = await seed();
    try {
      const job = await claimMonitoringJob();
      assert.ok(job);
      assert.equal((await POST(request("pause"))).status, 200);
      assert.equal((await POST(request("resume"))).status, 200);
      const snapshot = () => ({ ...sqlite.prepare(
        "SELECT state, next_run_at, last_status, lease_token, lease_until FROM monitoring_schedules WHERE id=?",
      ).get(id) });
      const before = snapshot();
      assert.equal(before.state, "active");
      assert.equal(before.lease_token, job.leaseToken);
      assert.ok(Date.parse(String(before.next_run_at).replace(" ", "T") + "Z") > Date.now());
      await releaseMonitoringJob(job, status, pause);
      assert.deepEqual(snapshot(), { ...before, lease_token: null, lease_until: null }, status);
      assert.equal(await claimMonitoringJob(), null);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM audit_logs").get()?.n, 2);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM scans").get()?.n, 0);
      assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM cost_ledger").get()?.n, 0);
    } finally {
      sqlite.close();
    }
  }
});
