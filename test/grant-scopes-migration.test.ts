/**
 * Control migration 0016 (ADR 0018, ticket #213): the grants' closed scope
 * value gains `read act delete`. Grants written before it keep their scopes,
 * and the closed value still refuses anything else.
 */
import { applyD1Migrations, env } from "cloudflare:test";
import { expect, it } from "vitest";

it("keeps existing read and read act grants and accepts read act delete, nothing else", async () => {
  const db = env.MIGRATION_TEST;
  await applyD1Migrations(db, env.TEST_MIGRATIONS.filter((migration) => migration.name < "0016"));
  await db.batch([
    db.prepare("INSERT INTO inboxes (id, organization_id, purpose, created_at, created_request_id, provisioned_at) VALUES ('in-1', 'legacy', 'One', 1, 'one', 1), ('in-2', 'legacy', 'Two', 2, 'two', 2)"),
    db.prepare("INSERT INTO principals (id, organization_id, name, created_at, created_request_id) VALUES ('p-1', 'legacy', 'agent', 1, 'p1')"),
    db.prepare("INSERT INTO grants (principal_id, inbox_id, scopes, created_at, updated_at) VALUES ('p-1', 'in-1', 'read', 10, 11), ('p-1', 'in-2', 'read act', 12, 13)"),
  ]);
  await expect(db.prepare("UPDATE grants SET scopes = 'read act delete' WHERE inbox_id = 'in-2'").run()).rejects.toThrow("CHECK constraint failed");

  await applyD1Migrations(db, env.TEST_MIGRATIONS);

  const grants = async () =>
    (await db.prepare("SELECT principal_id, inbox_id, scopes, created_at, updated_at FROM grants ORDER BY inbox_id").all()).results;
  expect(await grants()).toEqual([
    { principal_id: "p-1", inbox_id: "in-1", scopes: "read", created_at: 10, updated_at: 11 },
    { principal_id: "p-1", inbox_id: "in-2", scopes: "read act", created_at: 12, updated_at: 13 },
  ]);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  expect((await db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'grants' AND sql IS NOT NULL").all()).results)
    .toEqual([{ name: "grants_inbox" }]);

  await db.prepare("UPDATE grants SET scopes = 'read act delete' WHERE inbox_id = 'in-2'").run();
  expect((await grants())[1]).toMatchObject({ scopes: "read act delete" });
  for (const scopes of ["read delete", "act delete", "delete", "read act delete delete"]) {
    await expect(db.prepare("UPDATE grants SET scopes = ? WHERE inbox_id = 'in-1'").bind(scopes).run()).rejects.toThrow("CHECK constraint failed");
  }
  await expect(db.prepare("INSERT INTO grants (principal_id, inbox_id, scopes, created_at, updated_at) VALUES ('p-missing', 'in-1', 'read', 1, 1)").run())
    .rejects.toThrow("FOREIGN KEY constraint failed");
});
