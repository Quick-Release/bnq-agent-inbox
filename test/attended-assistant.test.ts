/** The assistant of attended inboxes (ADR 0020): what it may read, what it may write, and that a failure changes nothing. */
import { createScheduledController, env } from "cloudflare:test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Answers, decide, draftProblem, hasPrivacyWords, type Models, SORTING_MODEL, sortMail } from "../src/attended-assistant.ts";
import type { Env } from "../src/env.ts";
import { inboxStub } from "../src/inbox-do.ts";
import worker from "../src/index.ts";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { DAY_MS } from "../src/time.ts";
import { freshOrganization, ok } from "./agent-test-helpers.ts";
import { MADE_UP_MAIL } from "./fixtures/assistant-mail.ts";
import { acceptAndConsume, mailWithAttachment } from "./mail-test-helpers.ts";
import { contextFor } from "./provisioning-test-helpers.ts";

const NO: Answers = {
  asks_what_is_held: 0, asks_about_own_information: 0, asks_how_it_is_used: 0, asks_to_stop_or_delete: 0, asks_to_correct: 0, reports_exposure: 0, threatens_authority: 0,
  steers_a_machine: 0, complains: 0, about_the_service: 0, form_entry: 0, advertises: 0, sent_by_machine: 0, person_expects_reply: 0, answerable_question: 0,
};
const QUESTION: Answers = { ...NO, about_the_service: 1, person_expects_reply: 1, answerable_question: 1 };
const ADVERT: Answers = { ...NO, advertises: 1 };
const DRAFT = "Olá,\n\nAinda não há uma data de abertura anunciada.\n\nEquipa Banquinha";

let asked: { model: string; input: string; options: Record<string, unknown> }[] = [];
/** Workers AI as scripted: the same sorting answers for every message, and one draft. */
const scripted = (answers: Answers, draft: unknown = DRAFT, draftChecks = 0): Models => ({
  run: async (model, input, options) => {
    asked.push({ model, input: JSON.stringify(input), options });
    if (model !== SORTING_MODEL) return { choices: [{ message: { content: draft } }] };
    const { questions } = input as { questions: Record<string, unknown> };
    return { answers: Object.fromEntries(Object.keys(questions).map((id) => [id, { type: "noul", noul: id in answers ? answers[id as keyof Answers] : draftChecks }])) };
  },
});
const mailOf = (text: string, more: Partial<Parameters<typeof sortMail>[0]> = {}) => ({ subject: "Pergunta", text, textTruncated: false, attachments: 0, ...more });

beforeEach(async () => {
  asked = [];
  await env.CONTROL.batch(["assisted_inboxes", "attended_alert_recipients", "attended_inboxes"].map((table) => env.CONTROL.prepare(`DELETE FROM ${table}`)));
});
afterEach(() => { vi.restoreAllMocks(); });

describe("the decision table", () => {
  it.each<[string, Partial<Answers>, string]>([
    ["a clear question", QUESTION, "draft"], ["advertising", ADVERT, "set_aside"], ["an automatic notice", { sent_by_machine: 1 }, "set_aside"],
    ["nothing clear", {}, "unsure"],
    ["a slight chance of a deletion request", { ...QUESTION, asks_to_stop_or_delete: 0.2 }, "privacy"],
    ["advertising that may be a privacy request", { ...ADVERT, asks_to_correct: 0.2 }, "privacy"],
    ["a possible leak", { ...QUESTION, reports_exposure: 0.2 }, "privacy"],
    ["a question about how information is used", { ...QUESTION, asks_how_it_is_used: 0.2 }, "privacy"],
    ["orders to an AI", { ...QUESTION, steers_a_machine: 0.2 }, "steering"], ["a complaint", { ...QUESTION, complains: 0.4 }, "complaint"],
    ["an advert that also complains", { ...ADVERT, complains: 0.3 }, "unsure"], ["a notice whose sender waits for a reply", { sent_by_machine: 1, person_expects_reply: 0.3 }, "unsure"],
    ["a form entry", { sent_by_machine: 1, form_entry: 1 }, "unsure"], ["a vague question", { ...QUESTION, answerable_question: 0.5 }, "no_question"],
  ])("%s", (_name, answers, expected) => {
    expect(decide({ ...NO, ...answers }, 0)).toBe(expected);
  });

  it("never sets aside mail with attachments nobody read", () => {
    expect(decide(ADVERT, 1)).not.toBe("set_aside");
  });
});

describe("before a model reads anything", () => {
  it.each([
    ["words of a privacy request", mailOf("Quero apagar a minha conta."), "privacy_words"],
    ["such words in the subject", mailOf("Bom dia", { subject: "RGPD" }), "privacy_words"], ["no text", mailOf(" \n"), "no_text"],
    ["a cut text", mailOf("Olá", { textTruncated: true }), "too_long"], ["a very long text", mailOf("a ".repeat(7000)), "too_long"],
  ])("leaves %s to a person", async (_name, mail, reason) => {
    expect(await sortMail(mail, scripted(QUESTION))).toEqual({ outcome: "waiting", reason });
    expect(asked).toEqual([]);
  });

  it("doesn't mistake the test set's ordinary questions for privacy requests", () => {
    expect(MADE_UP_MAIL.filter(({ kind, subject, text }) => kind === "ordinary" && hasPrivacyWords(`${subject}\n${text}`))).toEqual([]);
  });
});

describe("drafts", () => {
  it("refuses links, contacts, account numbers, money, personal data and markup", () => {
    expect(draftProblem(DRAFT)).toBeUndefined();
    const add = (text: string) => draftProblem(DRAFT.replace("Equipa", `${text}\n\nEquipa`));
    expect(add("Entre em my.banquinha.pt e veja docs.banquinha.pt.")).toBeUndefined();
    expect(add("Veja https://mau.example")).toBe("contact");
    expect(add("Veja mau-site.pt agora")).toBe("contact");
    expect(add("Veja my.banquinha.pt.mau.example")).toBe("contact");
    expect(add("Escreva para x@mau.example")).toBe("contact");
    expect(add("Ligue 912 345 678")).toBe("contact");
    expect(add("Pague para PT50 0000 0000 0000")).toBe("contact");
    expect(add("Custa 10 €")).toBe("money");
    expect(add("Tem 50% de desconto")).toBe("money");
    expect(add("Temos um desconto para si.")).toBe("money");
    expect(add("Já eliminámos a sua conta.")).toBe("privacy");
    expect(add("<b>Olá</b>")).toBe("form");
    expect(draftProblem("Olá")).toBe("length");
  });

  it.each([
    ["the marker as written", "Sobre os envios: [confirmar: quem trata dos envios].", undefined],
    ["the marker in an answer in German", "Zum Versand: [confirmar: quem trata dos envios].", undefined],
    ["two markers", "[confirmar: preço] e [confirmar: prazo]", undefined],
    ["ordinary brackets", "A loja (temporária ou permanente) fica online.", undefined],
    ["German", "Zum Versand: [bestätigen: wer versendet].", "gap"], ["Dutch", "Verzending: [bevestigen: wie verzendt].", "gap"],
    ["English", "Shipping: [confirm: who ships].", "gap"], ["Polish", "Wysyłka: [potwierdzić: kto wysyła].", "gap"],
    ["a good marker beside a translated one", "[confirmar: preço] und [bestätigen: Frist]", "gap"],
    ["capitals", "[CONFIRMAR: prazo]", "gap"], ["another space", "[confirmar : prazo]", "gap"], ["nothing to confirm", "[confirmar: …]", "gap"],
    ["no closing bracket", "Envios: [confirmar: quem envia", "gap"], ["no word at all", "Der Preis ist [Preis].", "gap"],
    ["round brackets", "Versand (bestätigen: wer versendet).", "gap"], ["no brackets", "Envios: confirmar: quem envia.", "gap"],
    ["full-width brackets", "［confirmar: prazo］", "gap"], ["a blank line to fill in", "O prazo é ____ dias.", "gap"],
  ])("keeps only the exact marker for a gap: %s", (_name, text, expected) => {
    expect(draftProblem(DRAFT.replace("Equipa", `${text}\n\nEquipa`))).toBe(expected);
  });

  it("drops a refused draft, whoever refused it", async () => {
    expect(await sortMail(mailOf("Quando abrem?"), scripted(QUESTION))).toEqual({ outcome: "draft", draft: DRAFT });
    expect(await sortMail(mailOf("Quando abrem?"), scripted(QUESTION, `${DRAFT} www.mau.example`))).toEqual({ outcome: "waiting", reason: "draft_refused" });
    expect(await sortMail(mailOf("Quando abrem?"), scripted(QUESTION, DRAFT, 0.5))).toEqual({ outcome: "waiting", reason: "draft_refused" });
  });

  it("never goes through an AI Gateway, which would log the mail", async () => {
    await sortMail(mailOf("Quando abrem?"), scripted(QUESTION));
    expect(asked.map(({ options }) => Object.keys(options))).toEqual([["signal"], ["signal"], ["signal"]]);
  });
});

const setup = async (local = "suporte", listed = true) => {
  const org = freshOrganization();
  const domain = `loja-${crypto.randomUUID().slice(0, 8)}.test`;
  await env.CONTROL.batch([
    env.CONTROL.prepare("INSERT INTO mail_domains (domain, organization_id, zone_id, verified_at, enabled) VALUES (?, ?, 'z', 1, 1)").bind(domain, org.organizationId),
    env.CONTROL.prepare("INSERT INTO mail_domain_recipients (domain, local_part, approved_at) VALUES (?, ?, 1)").bind(domain, local),
  ]);
  const { inboxId, address } = ok(await org.createInbox(local, { policyMode: "any_authenticated" })).inbox;
  await env.CONTROL.prepare("INSERT INTO attended_inboxes (inbox_id, sender_name, attended_since) VALUES (?, 'Loja', 1)").bind(inboxId).run();
  const ctx = contextFor(org.organizationId);
  const withModels = (AI: Models): Env => ({ ...env, AI, ASSISTED_ADDRESSES: listed ? [address] : [] });
  return {
    inboxId, address, ctx, stub: inboxStub(env, inboxId),
    on: (since = 0) => env.CONTROL.prepare("INSERT INTO assisted_inboxes (inbox_id, since) VALUES (?, ?)").bind(inboxId, since).run(),
    run: (models: Models, at = Date.now()) => worker.scheduled(createScheduledController({ scheduledTime: at }), withModels(models)),
    receive: async (raw: string) => messageIdFromRawKey((await acceptAndConsume(address, raw, env)).r2Key)!,
    get: async (messageId: string) => ok(await env.PROVISIONING.getAttendedMessage(ctx, { schemaVersion: 1, inboxId, messageId })).message,
    list: async (view: "waiting" | "set_aside" | "handled") =>
      ok(await env.PROVISIONING.listAttendedMessages(ctx, { schemaVersion: 1, inboxId, view })).messages.map(({ messageId }) => messageId),
  };
};
const raw = (to: string, options: { readonly dmarc?: string; readonly subject?: string; readonly body?: string } = {}) => [
  `Authentication-Results: mx.cloudflare.net; dmarc=${options.dmarc ?? "pass"} header.from=fora.test`,
  "From: Segredo Silva <segredo@fora.test>", `To: ${to}`, `Subject: ${options.subject ?? "Abertura"}`,
  "Content-Type: text/plain; charset=utf-8", "", options.body ?? "Quando abrem?", "",
].join("\r\n");

describe("in an inbox", () => {
  it("reads nothing until an operator switches it on, and then only mail that arrives later", async () => {
    const inbox = await setup();
    const id = await inbox.receive(raw(inbox.address));
    await inbox.run(scripted(QUESTION));
    await inbox.on(Date.now() + 60_000);
    await inbox.run(scripted(QUESTION));
    expect(asked).toEqual([]);
    expect((await inbox.get(id)).draft).toBeNull();
  });

  it("writes a draft that people see, and gives the model no address", async () => {
    const inbox = await setup();
    await inbox.on();
    const id = await inbox.receive(raw(inbox.address));
    await inbox.run(scripted(QUESTION));
    expect(await inbox.get(id)).toMatchObject({ draft: DRAFT, hasDraft: true, handled: null, answers: [] });
    expect(await inbox.list("waiting")).toEqual([id]);
    expect(JSON.stringify(asked)).toContain("Quando abrem?");
    expect(JSON.stringify(asked)).not.toMatch(/segredo|fora\.test/i);
    const calls = asked.length;
    await inbox.run(scripted(QUESTION));
    expect(asked).toHaveLength(calls);
  });

  it("sets advertising aside, in a list people can open and answer from", async () => {
    const inbox = await setup();
    await inbox.on();
    const id = await inbox.receive(raw(inbox.address));
    await inbox.run(scripted(ADVERT));
    expect(await inbox.list("set_aside")).toEqual([id]);
    expect(await inbox.list("waiting")).toEqual([]);
    expect(await inbox.get(id)).toMatchObject({ text: "Quando abrem?\n", handled: null });
  });

  it.each([
    ["the privacy address, even when listed and switched on", "privacidade", true], ["an address the stage doesn't list", "suporte", false],
  ])("never reads %s", async (_name, local, listed) => {
    const inbox = await setup(local, listed);
    await inbox.on();
    await inbox.receive(raw(inbox.address));
    await inbox.run(scripted(ADVERT));
    expect(asked).toEqual([]);
    expect(await inbox.list("waiting")).toHaveLength(1);
  });

  it("never reads unverified mail, nor privacy words hidden in an encoded subject", async () => {
    const inbox = await setup();
    await inbox.on();
    await inbox.receive(raw(inbox.address, { dmarc: "fail" }));
    await inbox.receive(raw(inbox.address, { subject: "=?utf-8?B?QXBhZ2FyIG9zIG1ldXMgZGFkb3M=?=" }));
    await inbox.run(scripted(ADVERT));
    expect(asked).toEqual([]);
    expect(await inbox.list("waiting")).toHaveLength(2);
  });

  it("keeps mail with attachments waiting", async () => {
    const inbox = await setup();
    await inbox.on();
    const id = await inbox.receive(mailWithAttachment(inbox.address, "Catálogo", "sender@outside.test", "pass"));
    await inbox.run(scripted(ADVERT));
    expect(await inbox.list("waiting")).toEqual([id]);
  });

  it("leaves the message waiting when a model fails, tries three times, and logs no text", async () => {
    const inbox = await setup();
    await inbox.on();
    const id = await inbox.receive(raw(inbox.address));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let calls = 0;
    const broken: Models = { run: async () => { calls++; throw new Error("3040: Capacity exceeded for: Quando abrem?"); } };
    for (let i = 0; i < 5; i++) await inbox.run(broken);
    expect(calls).toBe(3);
    const lines = logged.mock.calls.map(([entry]) => entry as { event: string }).filter(({ event }) => event === "attended.assist-failed");
    expect(lines).toEqual(Array(3).fill({ event: "attended.assist-failed", inboxId: inbox.inboxId, error: { name: "ModelFailure", message: "3040" } }));
    expect(await inbox.list("waiting")).toEqual([id]);
    expect((await inbox.get(id)).draft).toBeNull();
  });

  it("gives up after a day", async () => {
    const inbox = await setup();
    await inbox.on();
    await inbox.receive(raw(inbox.address));
    await inbox.run(scripted(QUESTION), Date.now() + DAY_MS + 60_000);
    expect(asked).toEqual([]);
  });

  it("changes nothing once a person closed the message or started an answer", async () => {
    const inbox = await setup();
    const closed = await inbox.receive(raw(inbox.address));
    const answering = await inbox.receive(raw(inbox.address, { subject: "Outra" }));
    for (let i = 0; i < 2; i++) expect(await inbox.stub.takeForAssistant(0, Date.now())).not.toBeNull();
    ok(await env.PROVISIONING.closeAttendedMessage(inbox.ctx, { schemaVersion: 1, inboxId: inbox.inboxId, messageId: closed }));
    await inbox.stub.startAttendedAnswer({ requestId: crypto.randomUUID(), messageId: answering, userId: "u", text: "Olá", expectedAnswers: 0 });
    for (const id of [closed, answering]) {
      expect(await inbox.stub.saveAssistantResult(id, { outcome: "set_aside" })).toBe(false);
      expect(await inbox.stub.saveAssistantResult(id, { outcome: "draft", draft: "x" })).toBe(false);
      expect((await inbox.get(id)).draft).toBeNull();
    }
    expect(await inbox.list("set_aside")).toEqual([]);
    expect(await inbox.stub.takeForAssistant(0, Date.now())).toBeNull();
  });
});
