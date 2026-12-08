import { adminSecretsStore, applyD1Migrations, env } from "cloudflare:test";
import { TEST_DNS_READ_TOKEN } from "./dns-zone.ts";

await applyD1Migrations(env.CONTROL, env.TEST_MIGRATIONS);
// The local Secrets Store starts empty; the fake DNS records API expects this token.
await adminSecretsStore(env.DNS_READ_TOKEN).create(TEST_DNS_READ_TOKEN);
