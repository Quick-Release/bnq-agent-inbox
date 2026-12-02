/**
 * Provisioning RPC for Banquinha, reached only through a service binding
 * (ADR 0004). Caller identity comes from `ctx.props`, set in the caller's
 * binding configuration; every method checks the inbox belongs to that client.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect, Schema } from "effect";
import { isValidLocalPart } from "./address.ts";
import { ControlLayer, createInbox, deadLetters, inboxOwner, publishInboxQuota } from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";
import { normaliseAllowlistEntry, policyModes, type PolicyMode } from "./sender-policy.ts";

const NOT_FOUND = { ok: false as const, error: "inbox not found" };
const isString = Schema.is(Schema.String);
const isPolicyMode = Schema.is(Schema.Literals(policyModes));
const isStringArray = Schema.is(Schema.Array(Schema.String));
const isActingUserId = Schema.is(Schema.String.check(Schema.isTrimmed(), Schema.isMinLength(1), Schema.isMaxLength(256)));
const QuarantinePageOptions = Schema.Struct({
  limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
  cursor: Schema.optionalKey(Schema.Struct({
    receivedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    id: Schema.NonEmptyString,
  })),
});
const isQuarantinePageOptions = Schema.is(QuarantinePageOptions);
const INVALID_ENTRY = { ok: false as const, error: "invalid allowlist entry" };
const INVALID_ACTING_USER = { ok: false as const, error: "invalid acting user" };

export interface CallerProps {
  readonly clientId: string;
}

export class ProvisioningEntrypoint extends WorkerEntrypoint<Env, CallerProps> {
  private clientId(): string {
    const id = this.ctx.props?.clientId;
    if (typeof id !== "string" || id.length === 0) throw new Error("caller has no clientId in props");
    return id;
  }

  /**
   * Same answer for "missing" and "not yours", so callers cannot probe ids.
   * Expected failures are returned as values: an error thrown across RPC was
   * logged by the runtime as an uncaught rejection ("code had hung") in
   * spike 0002.
   */
  private async ownedInbox(inboxId: string) {
    const clientId = this.clientId();
    if (!isString(inboxId)) return undefined;
    const owner = await Effect.runPromise(inboxOwner(inboxId).pipe(Effect.provide(ControlLayer(this.env.CONTROL))));
    return owner?.client_id === clientId
      ? { stub: inboxStub(this.env, inboxId), quotaRevision: owner.quota_revision }
      : undefined;
  }

  /** Returns the props the platform delivered (spike question 12). */
  whoAmI(): { readonly props: unknown } {
    return { props: this.ctx.props };
  }

  async createInbox(input: { readonly localPart: string }) {
    const clientId = this.clientId();
    const localPart = String(input.localPart).toLowerCase();
    if (!isValidLocalPart(localPart)) throw new Error("invalid local part");
    const result = await Effect.runPromise(
      createInbox({ id: crypto.randomUUID(), clientId, localPart }).pipe(
        Effect.map((r) => ({ ok: true as const, ...r })),
        Effect.catchTag("AddressTaken", () => Effect.succeed({ ok: false as const, error: "address taken" })),
        Effect.provide(ControlLayer(this.env.CONTROL)),
      ),
    );
    if (result.ok) {
      // Touch the DO so its migrations run now, and report where it lives.
      const where = await inboxStub(this.env, result.inboxId).whereAmI();
      return { ...result, address: `${localPart}@${this.env.MAIL_DOMAIN}`, durableObject: where };
    }
    return result;
  }

  async listMessages(inboxId: string) {
    const inbox = await this.ownedInbox(inboxId);
    return inbox ? { ok: true as const, messages: await inbox.stub.list() } : NOT_FOUND;
  }

  async searchMessages(inboxId: string, query: string) {
    const inbox = await this.ownedInbox(inboxId);
    return inbox ? { ok: true as const, hits: await inbox.stub.search(query) } : NOT_FOUND;
  }

  async getSenderPolicy(inboxId: string) {
    const inbox = await this.ownedInbox(inboxId);
    return inbox ? { ok: true as const, ...await inbox.stub.getSenderPolicy() } : NOT_FOUND;
  }

  async listQuarantine(inboxId: string, page: typeof QuarantinePageOptions.Type = {}) {
    const inbox = await this.ownedInbox(inboxId);
    if (!inbox) return NOT_FOUND;
    if (!isQuarantinePageOptions(page)) return { ok: false as const, error: "invalid quarantine page" };
    return { ok: true as const, ...await inbox.stub.listQuarantine(page.limit ?? 50, page.cursor) };
  }

  async setPolicyMode(inboxId: string, mode: PolicyMode, actingUserId: string) {
    const inbox = await this.ownedInbox(inboxId);
    if (!inbox) return NOT_FOUND;
    if (!isPolicyMode(mode)) return { ok: false as const, error: "invalid policy mode" };
    if (!isActingUserId(actingUserId)) return INVALID_ACTING_USER;
    const actor = { clientId: this.clientId(), userId: actingUserId };
    const quota = await inbox.stub.setPolicyMode(mode, actor, this.env.INGESTION_LIMITS.storageQuota);
    await publishInboxQuota(this.env.CONTROL, inboxId, inbox.quotaRevision, quota);
    return { ok: true as const };
  }

  private async changeAllowlist(inboxId: string, change: "add" | "remove", entries: ReadonlyArray<string>, actingUserId: string) {
    const inbox = await this.ownedInbox(inboxId);
    if (!inbox) return NOT_FOUND;
    if (!isStringArray(entries)) return INVALID_ENTRY;
    if (!isActingUserId(actingUserId)) return INVALID_ACTING_USER;
    const normalised: string[] = [];
    for (const raw of entries) {
      const entry = normaliseAllowlistEntry(raw);
      if (entry === undefined) return INVALID_ENTRY;
      normalised.push(entry);
    }
    const actor = { clientId: this.clientId(), userId: actingUserId };
    const quota = await inbox.stub.changeAllowlist(change, normalised, actor, this.env.INGESTION_LIMITS.storageQuota);
    await publishInboxQuota(this.env.CONTROL, inboxId, inbox.quotaRevision, quota);
    return { ok: true as const };
  }

  addAllowlistEntries(inboxId: string, entries: ReadonlyArray<string>, actingUserId: string) {
    return this.changeAllowlist(inboxId, "add", entries, actingUserId);
  }

  removeAllowlistEntries(inboxId: string, entries: ReadonlyArray<string>, actingUserId: string) {
    return this.changeAllowlist(inboxId, "remove", entries, actingUserId);
  }

  /** Skeleton-only diagnostics. */
  async deadLetters() {
    this.clientId();
    return Effect.runPromise(deadLetters.pipe(Effect.provide(ControlLayer(this.env.CONTROL))));
  }
}
