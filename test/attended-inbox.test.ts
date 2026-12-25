/** Attended inboxes (ADR 0019): people see, answer, close and record; nothing is lost before that, and nobody else gets in. */
import { createScheduledController, env } from "cloudflare:test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import { type Answer, sendAnswer } from "../src/attended-desk.ts";
import { type AttendedInbox, ControlLayer, deleteInbox, pauseInbox } from "../src/control.ts";
import type { Env } from "../src/env.ts";
import { setGrant } from "../src/grants.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { DAY_MS, HOUR_MS } from "../src/time.ts";
import { freshOrganization, ok } from "./agent-test-helpers.ts";
import { acceptAndConsume, mailWithAttachment, withBudget } from "./mail-test-helpers.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { contextFor, notFound } from "./provisioning-test-helpers.ts";

interface Sent {
  readonly from: { readonly email: string; readonly name: string };
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly headers: Record<string, string>;
}
let sent: Sent[] = [];
let failWith: ((mail: Sent) => unknown) | undefined;
const testEnv: Env = {
  ...env,
  STAFF_EMAIL: { send: async (mail: Sent) => {
    const failure = failWith?.(mail);
    if (failure) throw failure;
    sent.push(mail);
    return { messageId: "<sent@test>" };
  } } as unknown as SendEmail,
};
const coded = (code: string) => Object.assign(new Error(code), { code });
const PEOPLE = ["ana@pessoal.test", "rui@pessoal.test"];

beforeEach(async () => {
  sent = [];
  failWith = undefined;
  // The scheduled run visits every attended inbox; keep each test to its own.
  await env.CONTROL.batch([env.CONTROL.prepare("DELETE FROM attended_alert_recipients"), env.CONTROL.prepare("DELETE FROM attended_inboxes")]);
});

const attend = (inboxId: string) => env.CONTROL.batch([
  env.CONTROL.prepare("INSERT INTO attended_inboxes (inbox_id, sender_name, attended_since) VALUES (?, 'Loja', 1)").bind(inboxId),
  ...PEOPLE.map((address) => env.CONTROL.prepare("INSERT INTO attended_alert_recipients (inbox_id, address) VALUES (?, ?)").bind(inboxId, address)),
]);

const setup = async (options: { retentionDays?: number } = {}) => {
  const org = freshOrganization();
  const domain = `loja-${crypto.randomUUID().slice(0, 8)}.test`;
  await env.CONTROL.batch([
    env.CONTROL.prepare("INSERT INTO mail_domains (domain, organization_id, zone_id, verified_at, enabled) VALUES (?, ?, 'z', 1, 1)").bind(domain, org.organizationId),
    env.CONTROL.prepare("INSERT INTO mail_domain_recipients (domain, local_part, approved_at) VALUES (?, 'suporte', 1)").bind(domain),
  ]);
  const { inboxId, address } = ok(await org.createInbox("suporte", { policyMode: "any_authenticated", ...options })).inbox;
  await attend(inboxId);
  const ref = (messageId: string) => ({ schemaVersion: 1, inboxId, messageId }) as const;
  const ctx = (more: Parameters<typeof contextFor>[1] = {}) => contextFor(org.organizationId, more);
  const attended: AttendedInbox = { inbox_id: inboxId, organization_id: org.organizationId, address, sender_name: "Loja" };
  return {
    org, inboxId, address, ref, ctx,
    stub: inboxStub(env, inboxId),
    list: async (view: "waiting" | "set_aside" | "handled") => ok(await env.PROVISIONING.listAttendedMessages(ctx(), { schemaVersion: 1, inboxId, view })),
    get: async (messageId: string) => ok(await env.PROVISIONING.getAttendedMessage(ctx(), ref(messageId))).message,
    answer: (messageId: string, more: Partial<Answer> = {}) =>
      sendAnswer({ requestId: crypto.randomUUID(), messageId, userId: "user-ana", text: "Já está.", expectedAnswers: 0, ...more }, attended, testEnv),
  };
};

const mail = (to: string, options: { readonly dmarc?: string; readonly subject?: string; readonly body?: string; readonly headers?: ReadonlyArray<string>; readonly type?: string } = {}) => [
  `Authentication-Results: mx.cloudflare.net; dmarc=${options.dmarc ?? "pass"} header.from=fora.test`,
  "From: =?utf-8?Q?Jo=C3=A3o?= <cliente@fora.test>", `To: ${to}`, `Subject: ${options.subject ?? "Os meus dados"}`,
  "Date: Fri, 25 Dec 2026 10:00:00 +0000", "Message-ID: <orig@fora.test>", ...(options.headers ?? []),
  `Content-Type: ${options.type ?? "text/plain"}; charset=utf-8`, "", options.body ?? "Quero apagar os meus dados.", "",
].join("\r\n");
const receive = async (to: string, raw: string, base: Env = testEnv) => messageIdFromRawKey((await acceptAndConsume(to, raw, base)).r2Key)!;
const run = (at: number) => worker.scheduled(createScheduledController({ scheduledTime: at }), testEnv);

describe("who can read attended mail", () => {
  it("answers owners and admins of the organization only, and only on attended inboxes", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address));
    const calls = (ctx: ReturnType<typeof contextFor>, inboxId = inbox.inboxId) => {
      const ref = { schemaVersion: 1, inboxId, messageId: id } as const;
      return [
        env.PROVISIONING.listAttendedMessages(ctx, { schemaVersion: 1, inboxId, view: "waiting" }),
        env.PROVISIONING.getAttendedMessage(ctx, ref),
        env.PROVISIONING.openAttendedFile(ctx, { ...ref, file: "original" }),
        env.PROVISIONING.answerAttendedMessage(ctx, { ...ref, text: "x", expectedAnswers: 0 }),
        env.PROVISIONING.closeAttendedMessage(ctx, ref),
        env.PROVISIONING.recordPrivacyRequest(ctx, { ...ref, type: "access", result: "fulfilled" }),
      ];
    };
    for (const refused of [{ actorRole: "member" }, { actorRole: "viewer" }, { impersonating: true }] as const) {
      for (const call of calls(inbox.ctx(refused))) expect(await call).toMatchObject({ ok: false, error: { code: "forbidden" } });
      expect(await env.PROVISIONING.listAttendedInboxes(inbox.ctx(refused), { schemaVersion: 1 })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    }
    const other = freshOrganization();
    for (const call of calls(contextFor(other.organizationId))) expect(await call).toEqual(notFound);
    expect(await env.PROVISIONING.listAttendedInboxes(contextFor(other.organizationId), { schemaVersion: 1 })).toEqual({ ok: true, inboxes: [] });
    // An ordinary inbox of the same organization stays unreadable to people.
    await env.CONTROL.batch([env.CONTROL.prepare("DELETE FROM attended_alert_recipients"), env.CONTROL.prepare("DELETE FROM attended_inboxes")]);
    for (const call of calls(inbox.ctx())) expect(await call).toEqual(notFound);
  });

  it("takes no agent grant", async () => {
    const inbox = await setup();
    const { principalId } = ok(await inbox.org.createPrincipal("agent")).principal;
    expect(await inbox.org.setGrant(principalId, inbox.inboxId, ["read"])).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    // Nor when the inbox became attended between the check and the write.
    const grant = { organizationId: inbox.org.organizationId, principalId, inboxId: inbox.inboxId, scopes: "read", now: Date.now() } as const;
    const audit = { at: 0, organizationId: null, actorUserId: null, actorRole: null, impersonating: null, caller: "test", requestId: null, traceId: null, correlationId: null, method: "setGrant", targetType: null, targetId: null, outcome: "ok", details: null };
    expect(await Effect.runPromise(setGrant(grant, audit).pipe(Effect.provide(ControlLayer(env.CONTROL))))).toBeUndefined();
  });

  it("audits who did what, without any mail text or address", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address));
    await env.PROVISIONING.getAttendedMessage(inbox.ctx({ actorUserId: "user-rui" }), inbox.ref(id));
    await env.PROVISIONING.closeAttendedMessage(inbox.ctx({ actorUserId: "user-rui" }), inbox.ref(id));
    const { results } = await env.CONTROL.prepare("SELECT actor_user_id, method, details FROM control_audit WHERE organization_id = ? AND method LIKE '%Attended%' ORDER BY id")
      .bind(inbox.org.organizationId).all();
    expect(results).toEqual([
      { actor_user_id: "user-rui", method: "getAttendedMessage", details: JSON.stringify({ messageId: id }) },
      { actor_user_id: "user-rui", method: "closeAttendedMessage", details: JSON.stringify({ messageId: id }) },
    ]);
  });
});

describe("what people see", () => {
  it("lists and shows mail from an unknown sender as plain text", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address, { subject: "=?utf-8?Q?Elimina=C3=A7=C3=A3o?=" }));
    expect(await inbox.list("waiting")).toMatchObject({
      waiting: 1, nextCursor: null,
      messages: [{ messageId: id, fromAddress: "cliente@fora.test", fromName: "João", senderVerified: true, subject: "Eliminação", handled: null, hasDraft: false }],
    });
    expect(await inbox.get(id)).toMatchObject({ text: "Quero apagar os meus dados.\n", textFromHtml: false, answerTo: "cliente@fora.test", answers: [], draft: null });
    expect(ok(await env.PROVISIONING.listAttendedInboxes(inbox.ctx(), { schemaVersion: 1 })).inboxes)
      .toEqual([{ inboxId: inbox.inboxId, address: inbox.address, waiting: 1, oldestWaitingAt: expect.any(Number) }]);
  });

  it("never returns markup from an HTML mail", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address, { type: "text/html", body: '<p>Olá</p><img src="https://track.test/p.gif"><script>x()</script>' }));
    const message = await inbox.get(id);
    expect(message).toMatchObject({ textFromHtml: true });
    expect(message.text).toContain("Olá");
    expect(message.text).not.toMatch(/<|script|x\(\)/);
  });

  it("marks unverified mail, and keeps it whole when the quarantine budget is full", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address, { dmarc: "fail" }), withBudget(testEnv, { bytes: 1, messages: 0 }));
    expect(await inbox.get(id)).toMatchObject({ senderVerified: false, contentDropped: false, text: "Quero apagar os meus dados.\n" });
  });

  it("streams a file and the original as downloads", async () => {
    const inbox = await setup();
    const raw = mailWithAttachment(inbox.address, "Anexo", "sender@outside.test", "pass");
    const id = await receive(inbox.address, raw);
    expect((await inbox.get(id)).files).toEqual([{ index: 0, filename: "invoice.pdf", declaredType: "application/pdf", size: 1, risky: false }]);
    const open = async (file: number | "original") => env.PROVISIONING.openAttendedFile(inbox.ctx(), { ...inbox.ref(id), file });
    const text = async (file: number | "original") => new Response(ok(await open(file)).body as unknown as ReadableStream).text();
    expect(await text(0)).toBe("x");
    expect(await text("original")).toBe(raw);
    expect(await open(1)).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("pages waiting mail oldest first and handled mail newest first", async () => {
    const inbox = await setup();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) ids.push(await receive(inbox.address, mail(inbox.address, { subject: `m${i}` })));
    const page = async (view: "waiting" | "handled") => {
      const seen: string[] = [];
      let cursor: { receivedAt: number; messageId: string } | undefined;
      do {
        const next = ok(await env.PROVISIONING.listAttendedMessages(inbox.ctx(), { schemaVersion: 1, inboxId: inbox.inboxId, view, limit: 2, ...(cursor ? { cursor } : {}) }));
        seen.push(...next.messages.map(({ messageId }) => messageId));
        cursor = next.nextCursor ?? undefined;
      } while (cursor);
      return seen;
    };
    expect(await page("waiting")).toEqual(ids);
    for (const id of ids) ok(await env.PROVISIONING.closeAttendedMessage(inbox.ctx(), inbox.ref(id)));
    expect(await page("handled")).toEqual([...ids].reverse());
  });
});

describe("answers", () => {
  it("goes out from the public address, in the same conversation, and records who sent it", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address));
    expect(await inbox.answer(id)).toEqual({ outcome: "sent", to: "cliente@fora.test" });
    expect(sent).toEqual([{
      from: { email: inbox.address, name: "Loja" }, to: "cliente@fora.test", subject: "Re: Os meus dados",
      text: expect.stringMatching(/^Já está\.\n\nEm .*, escreveu:\n> Quero apagar os meus dados\.\n$/),
      headers: { "In-Reply-To": "<orig@fora.test>", References: "<orig@fora.test>" },
    }]);
    expect(await inbox.get(id)).toMatchObject({
      handled: { as: "answered", byUserId: "user-ana" },
      answers: [{ text: "Já está.", to: "cliente@fora.test", byUserId: "user-ana", confirmed: true }],
    });
    expect((await inbox.list("waiting")).messages).toEqual([]);
  });

  it("never sends twice: a retried request, or two people at once", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address));
    const requestId = crypto.randomUUID();
    await inbox.answer(id, { requestId });
    expect(await inbox.answer(id, { requestId })).toEqual({ outcome: "sent", to: "cliente@fora.test" });
    expect(await inbox.answer(id, { userId: "user-rui" })).toEqual({ outcome: "changed", to: null });
    expect(sent).toHaveLength(1);
    expect(await inbox.answer(id, { userId: "user-rui", expectedAnswers: 1 })).toMatchObject({ outcome: "sent" });
  });

  it("keeps the message waiting when nothing was sent", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address));
    const requestId = crypto.randomUUID();
    failWith = () => coded("E_RATE_LIMIT_EXCEEDED");
    await expect(inbox.answer(id, { requestId })).rejects.toThrow("the answer was not sent: E_RATE_LIMIT_EXCEEDED");
    failWith = () => coded("E_RECIPIENT_SUPPRESSED");
    expect(await inbox.answer(id)).toEqual({ outcome: "not_delivered", to: "cliente@fora.test" });
    expect((await inbox.list("waiting")).waiting).toBe(1);
    failWith = undefined;
    expect(await inbox.answer(id, { requestId })).toMatchObject({ outcome: "sent" });
  });

  it("reports a send that was cut off instead of repeating it", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address));
    const request = { requestId: "cut-off", messageId: id, userId: "user-ana", text: "Olá", expectedAnswers: 0 };
    expect(await inbox.stub.startAttendedAnswer(request)).toMatchObject({ step: "send" });
    await expect(inbox.answer(id, request)).rejects.toThrow("still being sent");
    expect((await inbox.get(id)).answers).toMatchObject([{ confirmed: false }]);
    expect(sent).toEqual([]);
  });

  it.each([
    ["an internal error", () => coded("E_INTERNAL_SERVER_ERROR")], ["a lost connection", () => new Error("Network connection lost to cliente@fora.test")],
  ])("does not send again after %s, when the first may have gone out", async (_name, failure) => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address));
    const requestId = crypto.randomUUID();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    failWith = failure;
    expect(await inbox.answer(id, { requestId })).toEqual({ outcome: "unconfirmed", to: "cliente@fora.test" });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("fora.test");
    logged.mockRestore();
    failWith = undefined;
    await expect(inbox.answer(id, { requestId })).rejects.toThrow("still being sent");
    expect(sent).toEqual([]);
    expect(await inbox.get(id)).toMatchObject({ handled: null, answers: [{ confirmed: false }] });
    // The person may decide to send another one.
    expect(await inbox.answer(id, { expectedAnswers: 1 })).toMatchObject({ outcome: "sent" });
  });

  it("never reports an edited answer as sent under the first one's request id", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address));
    const requestId = crypto.randomUUID();
    await inbox.answer(id, { requestId });
    expect(await inbox.answer(id, { requestId, text: "Outra coisa." })).toEqual({ outcome: "changed", to: null });
  });

  it("finds and erases a form visitor's message by the address the answer goes to", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address, { headers: ["Reply-To: visitante@casa.test"] }));
    const by = { schemaVersion: 1, inboxId: inbox.inboxId, sender: "Visitante@casa.test" } as const;
    expect(ok(await env.PROVISIONING.findMessages(inbox.ctx(), by)).messages.map(({ messageId }) => messageId)).toEqual([id]);
    expect(await env.PROVISIONING.eraseMessages(inbox.ctx(), by)).toMatchObject({ ok: true, erased: 1 });
    expect((await inbox.list("waiting")).waiting).toBe(0);
  });

  it("answers the one Reply-To, and never the inbox's own domain", async () => {
    const inbox = await setup();
    const form = await receive(inbox.address, mail(inbox.address, { headers: ["Reply-To: Visitante <visitante@casa.test>"] }));
    expect(await inbox.answer(form)).toEqual({ outcome: "sent", to: "visitante@casa.test" });
    const loop = await receive(inbox.address, mail(inbox.address, { headers: [`Reply-To: ${inbox.address}`] }));
    expect((await inbox.get(loop)).answerTo).toBeNull();
    expect(await inbox.answer(loop)).toEqual({ outcome: "no_recipient", to: null });
  });

  it("records a privacy request's proof once, without any mail text", async () => {
    const inbox = await setup();
    const id = await receive(inbox.address, mail(inbox.address));
    await inbox.answer(id);
    const ctx = inbox.ctx();
    const record = { ...inbox.ref(id), type: "erasure", result: "fulfilled" } as const;
    expect(await env.PROVISIONING.recordPrivacyRequest(ctx, record)).toEqual({ ok: true });
    expect(await env.PROVISIONING.recordPrivacyRequest(ctx, record)).toEqual({ ok: true });
    expect(await env.PROVISIONING.recordPrivacyRequest(inbox.ctx(), { ...record, result: "refused" })).toMatchObject({ ok: false, error: { code: "invalid_state" } });
    expect(await (await env.PRIVACY_PROOF.get(`privacy-requests/${id}.json`))!.json()).toEqual({
      schemaVersion: 1, reference: id, receivedAt: expect.any(String), answeredAt: expect.any(String), recordedAt: expect.any(String),
      requestType: "erasure", result: "fulfilled", contact: "cliente@fora.test",
    });
    expect((await inbox.get(id)).proofRecordedAt).toEqual(expect.any(Number));
  });
});

describe("while mail waits", () => {
  it("tells each person without any content, once per news and again after a week", async () => {
    const inbox = await setup();
    await receive(inbox.address, mail(inbox.address));
    const now = Date.now();
    failWith = ({ to }) => to === PEOPLE[0] ? coded("E_RECIPIENT_SUPPRESSED") : undefined;
    await run(now);
    failWith = undefined;
    await run(now + HOUR_MS);
    // One person could not be reached; the other was told once.
    expect(sent.map(({ to }) => to)).toEqual([PEOPLE[1]]);
    expect(sent[0]).toMatchObject({ subject: "1 mensagem à espera", headers: { "Auto-Submitted": "auto-generated" } });
    expect(sent[0]!.text).toBe(`1 mensagem à espera em ${inbox.address}.\n\nPara ler e responder: https://portal.example.test/admin/mail\n`);
    await receive(inbox.address, mail(inbox.address));
    await run(now + 2 * HOUR_MS);
    await run(now + 6 * DAY_MS);
    expect(sent.slice(1).map(({ to, subject }) => [to, subject])).toEqual(PEOPLE.map((to) => [to, "2 mensagens à espera"]));
    await run(now + 8 * DAY_MS);
    await run(now + 8 * DAY_MS + HOUR_MS);
    expect(sent).toHaveLength(5);
  });

  it("still tells people about a message that arrived while an alert was going out", async () => {
    const inbox = await setup();
    await receive(inbox.address, mail(inbox.address));
    const due = (await inbox.stub.dueAttendedAlert(Date.now()))!;
    const late = await receive(inbox.address, mail(inbox.address));
    await inbox.stub.attendedAlerted([...due.messageIds], Date.now());
    expect(await inbox.stub.dueAttendedAlert(Date.now())).toEqual({ waiting: 2, messageIds: [late] });
  });

  it("tries again on the next run when nobody could be told", async () => {
    const inbox = await setup();
    await receive(inbox.address, mail(inbox.address));
    failWith = () => coded("E_INTERNAL_SERVER_ERROR");
    await run(Date.now());
    failWith = undefined;
    await run(Date.now() + HOUR_MS);
    expect(sent).toHaveLength(2);
  });

  it("deletes nothing that waits for a person; once handled, retention runs", async () => {
    const inbox = await setup({ retentionDays: 7 });
    const verified = await receive(inbox.address, mail(inbox.address));
    const unverified = await receive(inbox.address, mail(inbox.address, { dmarc: "fail" }));
    const later = Date.now() + 400 * DAY_MS;
    await run(later);
    expect((await inbox.list("waiting")).messages.map(({ messageId }) => messageId)).toEqual([verified, unverified]);
    expect(await inbox.get(unverified)).toMatchObject({ contentDropped: false });
    for (const id of [verified, unverified]) ok(await env.PROVISIONING.closeAttendedMessage(inbox.ctx(), inbox.ref(id)));
    // Handled now, long past their period: kept a while longer, to record a proof or notice a wrong close.
    await run(Date.now() + 29 * DAY_MS);
    expect((await inbox.list("handled")).messages).toHaveLength(2);
    expect(await inbox.get(unverified)).toMatchObject({ contentDropped: false });
    await run(later);
    await run(later);
    expect((await inbox.list("handled")).messages).toEqual([]);
  });

  it("can be paused or deleted by nobody in Banquinha until an operator releases it", async () => {
    const inbox = await setup();
    const refused = { ok: false, error: { code: "invalid_state", message: "an attended inbox can only be paused or deleted by an operator" } };
    for (const actorRole of ["owner", "admin"] as const) {
      expect(await inbox.org.as({ actorRole }).pauseInbox(inbox.inboxId)).toEqual(refused);
      expect(await inbox.org.as({ actorRole }).deleteInbox(inbox.inboxId)).toEqual(refused);
    }
    // Nor when it became attended between the check and the write.
    const audit = { at: 0, organizationId: null, actorUserId: null, actorRole: null, impersonating: null, caller: "test", requestId: null, traceId: null, correlationId: null, method: "test", targetType: null, targetId: null, outcome: "ok", details: null };
    for (const write of [pauseInbox(inbox.inboxId, Date.now(), audit), deleteInbox(inbox.inboxId, Date.now(), audit)]) {
      expect(await Effect.runPromise(write.pipe(Effect.provide(ControlLayer(env.CONTROL))))).toBe(false);
    }
    await receive(inbox.address, mail(inbox.address));
    expect((await inbox.list("waiting")).waiting).toBe(1);

    await env.CONTROL.batch([env.CONTROL.prepare("DELETE FROM attended_alert_recipients"), env.CONTROL.prepare("DELETE FROM attended_inboxes")]);
    expect(await inbox.org.pauseInbox(inbox.inboxId)).toEqual({ ok: true });
    ok(await inbox.org.deleteInbox(inbox.inboxId));
  });
});
