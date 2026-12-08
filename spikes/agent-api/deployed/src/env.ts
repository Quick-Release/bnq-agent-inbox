import type { ProbeInbox } from "./inbox.ts";

export interface Env {
  /** The product's control database schema (migrations/control), EU. */
  readonly CONTROL: D1Database;
  readonly MAIL: R2Bucket;
  readonly INBOX: DurableObjectNamespace<ProbeInbox>;
  /** Read budget per principal, charged once per HTTP request (ADR 0006 shape). */
  readonly RL_READ: RateLimit;
  /** Question 12 only: `delta > 1`. */
  readonly RL_DELTA: RateLimit;
  readonly PROBE_KEY_SHA256: string;
  /** "1" under `wrangler dev`: local workerd has no DO jurisdictions. */
  readonly LOCAL_TEST?: string;
}

/** Every inbox DO lives in the EU namespace, as in the product. */
export const inboxes = (env: Env) => (env.LOCAL_TEST === "1" ? env.INBOX : env.INBOX.jurisdiction("eu"));

export const json = (value: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(value), { status, headers: { "content-type": "application/json", ...headers } });

export const CHALLENGE = 'Bearer realm="bnq-agent-inbox", error="invalid_token"';
