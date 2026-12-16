/**
 * The closed union of log events (ADR 0011), pinned at the type level: an
 * unknown event, a wrong level or an extra field does not compile, and the
 * only string fields that are not fixed codes are the ids listed here and an
 * error's `{ name, message }`.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { type FieldsOf, log, type LogEvent, type LogEvents, loggedError } from "../src/log.ts";

/** Every union member of every event's fields. */
type AllFields = { [E in LogEvent]: LogEvents[E]["fields"] }[LogEvent];
type KeysOfUnion<T> = T extends unknown ? keyof T : never;
/** Keys whose value admits any string, at any depth. */
type FreeText<T, Prefix extends string = ""> = T extends unknown ? {
    [K in keyof T & string]: string extends T[K] ? `${Prefix}${K}`
      : T[K] extends object | null ? FreeText<Exclude<T[K], null>, `${Prefix}${K}.`>
      : never;
  }[keyof T & string]
  : never;

describe("the closed union of log events", () => {
  it("allows free text only in ids, codes and an error's name and message", () => {
    expectTypeOf<FreeText<AllFields>>().toEqualTypeOf<
      | "inboxId" | "subscriptionId" | "r2Key" | "id" | "duplicateOf" | "principalId" | "keyId" | "prefix"
      | "unparsed" | "outcome" | "name"
      | "error.name" | "error.message"
    >();
  });

  it("never names an address, IP, subject, body, query or token field", () => {
    expectTypeOf<Extract<KeysOfUnion<AllFields>, "to" | "from" | "ip" | "subject" | "body" | "q" | "query" | "token">>()
      .toEqualTypeOf<never>();
  });

  it("refuses unknown events, wrong levels and extra fields", () => {
    // Type-checked only, never called.
    const _calls = () => {
      log("info", "email.rejected", { reason: "unknown_address" });
      // @ts-expect-error: not an event
      log("info", "email.bounced", {});
      // @ts-expect-error: `dlq.recorded` is an error
      log("info", "dlq.recorded", { inboxId: "i", r2Key: "k", attempts: 1 });
      // @ts-expect-error: no `to` on mail events
      log("info", "email.rejected", { reason: "unknown_address", to: "someone" });
      // @ts-expect-error: no free-text detail beside the error
      log("error", "consume.failed", { inboxId: "i", r2Key: "k", attempts: 1, error: loggedError(1), detail: "x" });
      // @ts-expect-error: an error is only `{ name, message }`
      log("error", "reconcile.failed", { error: { name: "E", message: "m", stack: "s" } });
      // @ts-expect-error: `keyId` only for an expired or revoked credential
      log("warn", "agent_auth_failed", { reason: "unknown", keyId: "k" });
    };
    expectTypeOf(_calls).toBeFunction();
    expectTypeOf<FieldsOf<"agent_auth_failed">>().toEqualTypeOf<
      { readonly reason: "missing" | "malformed" | "unknown" } | { readonly reason: "expired" | "revoked"; readonly keyId: string }
    >();
  });
});

describe("loggedError", () => {
  it("keeps an error's name and the first 200 characters of its message", () => {
    expect(loggedError(new RangeError("x".repeat(250)))).toEqual({ name: "RangeError", message: "x".repeat(200) });
  });

  it("reduces a thrown non-error to its type and text", () => {
    expect(loggedError("plain")).toEqual({ name: "string", message: "plain" });
    expect(loggedError(undefined)).toEqual({ name: "undefined", message: "undefined" });
  });
});
