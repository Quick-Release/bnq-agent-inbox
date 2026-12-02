import { applyD1Migrations, env } from "cloudflare:test";

await applyD1Migrations(env.CONTROL, env.TEST_MIGRATIONS);
