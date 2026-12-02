/**
 * Provisioning RPC for Banquinha, reached only through a service binding
 * (ADR 0004). Caller identity comes from `ctx.props`, set in the caller's
 * binding configuration; every method checks the inbox belongs to that client.
 */
import { WorkerEntrypoint } from "cloudflare:workers";
import { Effect } from "effect";
import { isValidLocalPart } from "./address.ts";
import { ControlLayer, createInbox, deadLetters, inboxOwner } from "./control.ts";
import type { Env } from "./env.ts";
import { inboxStub } from "./inbox-do.ts";

const NOT_FOUND = { ok: false as const, error: "inbox not found" };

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
    const owner = await Effect.runPromise(inboxOwner(inboxId).pipe(Effect.provide(ControlLayer(this.env.CONTROL))));
    return owner && owner.client_id === clientId ? inboxStub(this.env, inboxId) : undefined;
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
    return inbox ? { ok: true as const, messages: await inbox.list() } : NOT_FOUND;
  }

  async searchMessages(inboxId: string, query: string) {
    const inbox = await this.ownedInbox(inboxId);
    return inbox ? { ok: true as const, hits: await inbox.search(query) } : NOT_FOUND;
  }

  /** Skeleton-only diagnostics. */
  async deadLetters() {
    this.clientId();
    return Effect.runPromise(deadLetters.pipe(Effect.provide(ControlLayer(this.env.CONTROL))));
  }
}
