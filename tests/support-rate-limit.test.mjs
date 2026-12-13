import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";

const sqlite = new DatabaseSync(":memory:");
sqlite.exec(`
CREATE TABLE support_tickets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  public_id TEXT NOT NULL UNIQUE,
  access_key_hash TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  requester_email TEXT NOT NULL,
  authenticated_user_id TEXT,
  question TEXT NOT NULL,
  page_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  status TEXT NOT NULL DEFAULT 'open',
  human_reply TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  answered_at TEXT
);
`);
sqlite.exec(readFileSync("drizzle/0008_support_ticket_rate_limit.sql", "utf8"));
const indexes = sqlite.prepare("PRAGMA index_list(support_tickets)").all();
assert.ok(indexes.some(row => row.name === "idx_support_tickets_email_created"));

const env = {
  DB: {
    prepare(query) {
      // D1 supports execution both directly and after binding parameters.
      function statement(values = []) {
        return {
          bind(...bound) {
            return statement(bound);
          },
          async all() {
            return { results: sqlite.prepare(query).all(...values) };
          },
          async run() {
            const result = sqlite.prepare(query).run(...values);
            return { meta: { changes: Number(result.changes) } };
          }
        };
      }
      return statement();
    }
  }
};
const source = readFileSync("db/support.ts", "utf8");
const compiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
new Function("require", "module", "exports", compiled)((name) => {
  if (name === "cloudflare:workers") return { env };
  throw new Error("Unexpected import: " + name);
}, loaded, loaded.exports);
const { createSupportTicket, listSupportTickets, SupportRateLimitError } = loaded.exports;
function input(id, email = "sender@example.org") {
  return {
    publicId: id, accessKeyHash: "hashed", requesterName: "Sender",
    requesterEmail: email, authenticatedUserId: null,
    question: "How can I fix my report?", pageUrl: "/contact",
  };
}
test("support rate limit permits five tickets and atomically rejects the sixth", async () => {
  const submissions = await Promise.allSettled(
    Array.from({ length: 8 }, (_, i) => createSupportTicket(input("ticket-" + i))),
  );
  assert.equal(submissions.filter(x => x.status === "fulfilled").length, 5);
  const rejected = submissions.filter(x => x.status === "rejected");
  assert.equal(rejected.length, 3);
  assert.ok(rejected.every(x => x.reason instanceof SupportRateLimitError));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM support_tickets").get().n, 5);
});
test("a different email can submit independently", async () => {
  await createSupportTicket(input("other-email", "second@example.org"));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM support_tickets WHERE requester_email = 'second@example.org'").get().n, 1);
});
test("older support messages do not permanently consume the hourly quota", async () => {
  sqlite.prepare("UPDATE support_tickets SET created_at = datetime('now','-2 hours') WHERE public_id = ?").run("ticket-0");
  await createSupportTicket(input("fresh-after-expiration"));
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM support_tickets WHERE requester_email = 'sender@example.org'").get().n, 6);
});
test("staff inbox prioritizes the oldest open tickets in a full, stable queue", async () => {
  // This is an isolated in-memory fixture, not a production data operation.
  sqlite.exec("DELETE FROM support_tickets");
  const insert = sqlite.prepare(`
    INSERT INTO support_tickets
      (public_id, access_key_hash, requester_name, requester_email, question, created_at, status)
    VALUES (?, 'hash', 'Sender', 'queue@example.org', 'Question', ?, ?)
  `);
  // Insert newer tickets first to verify that age, not insertion order, wins.
  for (let i = 0; i < 105; i++) insert.run("new-" + i, "2026-12-13 06:00:00", "open");
  insert.run("old-1", "2026-12-12 06:00:00", "open");
  insert.run("old-2", "2026-12-12 06:00:00", "open");
  insert.run("answered-1", "2026-12-13 07:00:00", "answered");
  insert.run("answered-2", "2026-12-13 07:00:00", "answered");

  const full = await listSupportTickets();
  assert.equal(full.length, 100);
  assert.deepEqual(full.map(row => row.publicId), [
    "old-1", "old-2", ...Array.from({ length: 98 }, (_, i) => "new-" + i),
  ]);
  assert.ok(full.every(row => row.status === "open"));

  // With fewer open tickets, retain newest-first history and stable tie order.
  sqlite.exec("UPDATE support_tickets SET status = 'answered' WHERE public_id LIKE 'new-%'");
  const reduced = await listSupportTickets();
  assert.equal(reduced.length, 100);
  assert.deepEqual(reduced.slice(0, 5).map(row => row.publicId),
    ["old-1", "old-2", "answered-2", "answered-1", "new-104"]);
});

after(() => sqlite.close());
