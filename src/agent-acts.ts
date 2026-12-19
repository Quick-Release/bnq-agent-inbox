/**
 * Worker side of agent acts (spec #36): idempotency keys, request
 * fingerprints and the mapping of the inbox's act outcomes to failures. The
 * steps inside the inbox are in `inbox-acts.ts`; the act operations in
 * `agent-operations.ts` compose both.
 */
import { Effect, Schema } from "effect";
import {
  DailyBudgetExhausted,
  IdempotencyKeyReused,
  InsufficientScope,
  InvalidState,
  InvalidSupersedes,
  LabelLimitExceeded,
  NotFound,
  RateLimited,
  VersionMismatch,
} from "./agent-failures.ts";
import { chargePrincipal, RETRY_AFTER_SECONDS } from "./agent-gate.ts";
import { canonicalJson } from "./canonical-json.ts";
import type { AgentPrincipal } from "./authenticate.ts";
import type { GrantScopeV1 } from "./contract/provisioning.ts";
import type { Env } from "./env.ts";
import type { ActOutcome, PlanRefusal } from "./inbox-acts.ts";

/** 1–255 visible ASCII characters (`%x21-7E`); a UUID is recommended. */
const KEY_PATTERN = /^[\x21-\x7e]{1,255}$/;

/** A decoded idempotency key, as MCP takes it (`idempotencyKey`). */
export const IdempotencyKey = Schema.String.check(Schema.isPattern(KEY_PATTERN));

/**
 * The HTTP `Idempotency-Key` header's key: a bare key, or a quoted
 * Structured Field string (RFC 9651 §3.3.3, the IETF draft's form) whose
 * escapes are decoded. Both forms of one key are the same key.
 * `undefined` when malformed or the decoded key is not 1–255 visible ASCII.
 */
export const parseIdempotencyKeyHeader = (header: string): string | undefined => {
  const value = header.trim();
  let key = value;
  if (value.startsWith('"')) {
    key = "";
    let i = 1;
    for (;;) {
      if (i >= value.length) return undefined;
      const char = value[i]!;
      if (char === '"') break;
      if (char === "\\") {
        const next = value[i + 1];
        if (next !== '"' && next !== "\\") return undefined;
        key += next;
        i += 2;
        continue;
      }
      if (char < " " || char > "~") return undefined;
      key += char;
      i++;
    }
    if (i !== value.length - 1) return undefined;
  }
  return KEY_PATTERN.test(key) ? key : undefined;
};

/**
 * Hex SHA-256 of the operation, the target message and the normalised input
 * (sorted keys; label lists as sorted sets, by the caller). The same key with
 * another fingerprint is `idempotency_key_reused`.
 */
export const fingerprint = async (operation: string, messageId: string, input: unknown): Promise<string> => {
  const bytes = new TextEncoder().encode(`${operation}\n${messageId}\n${canonicalJson(input)}`);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
};

/** The scope an act needs: `act`, or `delete` for an agent deletion (which a grant holds only with `act`, ADR 0018). */
export type ActScope = Exclude<GrantScopeV1, "read">;

/**
 * What every act checks in the Worker, in order, before touching the inbox:
 * the act burst binding (counts every act request, replays and no-ops too),
 * then the grant: no read grant is `not_found`, read without `scope` is
 * `insufficient_scope`.
 */
export const authorizeAct = (principal: AgentPrincipal, env: Env, inboxId: string, scope: ActScope = "act") =>
  Effect.gen(function* () {
    if (!(yield* Effect.promise(() => chargePrincipal(env.AGENT_ACT_LIMIT, principal, "act_rate")))) {
      return yield* new RateLimited({ retry_after_seconds: RETRY_AFTER_SECONDS });
    }
    yield* requireActGrant(principal, inboxId, scope);
  });

/** The grant check alone: no read grant is `not_found`, read without `scope` (or without `act`) is `insufficient_scope`. */
export const requireActGrant = (principal: AgentPrincipal, inboxId: string, scope: ActScope = "act") =>
  Effect.gen(function* () {
    const grant = principal.grants.find((candidate) => candidate.inboxId === inboxId);
    if (grant === undefined || !grant.scopes.includes("read")) return yield* new NotFound();
    if (!grant.scopes.includes("act") || !grant.scopes.includes(scope)) return yield* new InsufficientScope();
  });

/** Failures any act can return, for an operation's `E` and an endpoint's `error`. */
export type ActFailures = NotFound | InsufficientScope | RateLimited | VersionMismatch | IdempotencyKeyReused | DailyBudgetExhausted;
export const ACT_FAILURES = [NotFound, InsufficientScope, RateLimited, VersionMismatch, IdempotencyKeyReused, DailyBudgetExhausted] as const;

/** The failure a mutation's refusal (`PlanRefusal`) becomes. */
export type RefusalFailure<R extends PlanRefusal> = R extends { failure: "label_limit_exceeded" } ? LabelLimitExceeded
  : R extends { failure: "invalid_supersedes" } ? InvalidSupersedes
  : R extends { failure: "invalid_state" } ? InvalidState
  : never;

/** The inbox's outcome as the operation's success (`replayed` added) or failure. */
export const settleAct = <A extends object, R extends PlanRefusal = never>(
  outcome: ActOutcome<A, R>,
): Effect.Effect<A & { readonly replayed: boolean }, ActFailures | RefusalFailure<R>> => {
  if (outcome.ok) return Effect.succeed({ ...outcome.body, replayed: outcome.replayed });
  switch (outcome.failure) {
    case "label_limit_exceeded":
      return Effect.fail(new LabelLimitExceeded({ limit: outcome.limit }) as RefusalFailure<R>);
    case "invalid_supersedes":
      return Effect.fail(new InvalidSupersedes() as RefusalFailure<R>);
    case "invalid_state":
      return Effect.fail(
        new InvalidState({ agent_state: outcome.current.agent_state, version: outcome.current.version }) as RefusalFailure<R>,
      );
    case "not_found":
      return Effect.fail(new NotFound());
    case "idempotency_key_reused":
      return Effect.fail(new IdempotencyKeyReused());
    case "version_mismatch":
      return Effect.fail(new VersionMismatch({ agent_state: outcome.current.agent_state, version: outcome.current.version }));
    case "daily_budget_exhausted":
      return Effect.fail(new DailyBudgetExhausted({ retry_after_seconds: outcome.retryAfterSeconds }));
  }
};
