import { applyD1Migrations, env } from "cloudflare:test";
import { expect, it } from "vitest";

it("migrates existing addresses and tombstones without changing inbox identity or losing foreign-key integrity", async () => {
  const db = env.MIGRATION_TEST;
  const legacy = env.TEST_MIGRATIONS.filter((migration) => migration.name < "0012");
  await applyD1Migrations(db, legacy);
  await db.batch([
    db.prepare("INSERT INTO inboxes (id, organization_id, purpose, created_at, created_request_id, provisioned_at) VALUES ('old-live', 'legacy', 'Live', 1, 'live', 1), ('old-deleted', 'legacy', 'Deleted', 2, 'deleted', 2)"),
    db.prepare("UPDATE inboxes SET status = 'deleted', deleted_at = 3 WHERE id = 'old-deleted'"),
    db.prepare("INSERT INTO addresses (local_part, inbox_id, tombstoned_at) VALUES ('legacy-live', 'old-live', NULL), ('legacy-gone', 'old-deleted', 3)"),
  ]);
  await applyD1Migrations(db, env.TEST_MIGRATIONS);
  expect((await db.prepare("SELECT domain, local_part, inbox_id, tombstoned_at FROM addresses ORDER BY local_part").all()).results).toEqual([
    { domain: "", local_part: "legacy-gone", inbox_id: "old-deleted", tombstoned_at: 3 },
    { domain: "", local_part: "legacy-live", inbox_id: "old-live", tombstoned_at: null },
  ]);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  await expect(db.prepare("INSERT INTO addresses (local_part, inbox_id) VALUES ('legacy-gone', 'old-live')").run()).rejects.toThrow("UNIQUE constraint failed");
});
