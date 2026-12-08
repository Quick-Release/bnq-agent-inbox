/** Setup for the act suites (spec #36): an inbox delivering mail, principals with grants, and act calls on both doors. */
import { createExecutionContext, env } from "cloudflare:test";
import worker from "../src/index.ts";
import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { messageIdFromRawKey } from "../src/mail-keys.ts";
import { agent, freshIp, freshOrganization, HOST, newInbox, ok } from "./agent-test-helpers.ts";
import { acceptAndConsume, cloudflareAuth } from "./mail-test-helpers.ts";
import { callTool, type Lane, readRpc } from "./mcp-test-helpers.ts";

export const SENDER = "sender@outside.test";
const AUTH = cloudflareAuth("mx.cloudflare.net; dkim=pass header.d=outside.test; spf=pass smtp.mailfrom=bounce@outside.test; dmarc=pass header.from=outside.test policy.dmarc=reject");

export type Scopes = ReadonlyArray<"read" | "act">;

/** An inbox delivering mail from `SENDER`, one delivered message, and a principal with `scopes` on the inbox. */
export const actableInbox = async (scopes: Scopes = ["read", "act"]) => {
  const org = freshOrganization();
  const inbox = await newInbox(org);
  expect(await org.addAllowlistEntries(inbox.id, [SENDER])).toEqual({ ok: true });
  const actor = await agent(org);
  ok(await org.setGrant(actor.principalId, inbox.id, scopes));
  const messageId = await deliver(inbox.address);
  return { org, inbox, actor, messageId };
};

/** Delivers one plain message to `address` through the mail handlers; returns its id. */
export const deliver = async (address: string, subject = "Hello") => {
  const raw = [AUTH, `From: <${SENDER}>`, `To: <${address}>`, `Subject: ${subject}`,
    `Message-ID: <${crypto.randomUUID()}@outside.test>`, "Content-Type: text/plain; charset=utf-8", "", "Body", ""].join("\r\n");
  return messageIdFromRawKey((await acceptAndConsume(address, raw)).r2Key)!;
};

export interface StateCall {
  readonly token: string;
  readonly inboxId: string;
  readonly messageId: string;
  readonly state: string;
  readonly expectedVersion?: number;
  /** The `Idempotency-Key` header as sent; `null` sends none. Default: a fresh UUID. */
  readonly key?: string | null;
}

export const stateRequest = (call: StateCall) =>
  new Request(`https://${HOST}/v1/inboxes/${call.inboxId}/messages/${call.messageId}/state`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${call.token}`,
      "cf-connecting-ip": freshIp(),
      "content-type": "application/json",
      ...(call.key === null ? {} : { "idempotency-key": call.key ?? crypto.randomUUID() }),
    },
    body: JSON.stringify({ state: call.state, ...(call.expectedVersion === undefined ? {} : { expected_version: call.expectedVersion }) }),
  });

/** `POST …/state` through the Worker's `fetch`. */
export const setStateHttp = (call: StateCall) => exports.default.fetch(stateRequest(call));

/** Calls the Worker with a replaced environment (smaller limits, a counting limiter). */
export const sendWith = (request: Request, e: typeof env) =>
  worker.fetch(request as Request<unknown, IncomingRequestCfProperties>, e, createExecutionContext());

/** The MCP `set_state` call; `key` is the decoded `idempotencyKey` (default a fresh UUID). */
export const setStateMcpRequest = (call: Omit<StateCall, "key"> & { readonly key?: string; readonly lane?: Lane }) =>
  callTool("set_state", {
    inboxId: call.inboxId,
    messageId: call.messageId,
    state: call.state,
    ...(call.expectedVersion === undefined ? {} : { expectedVersion: call.expectedVersion }),
    idempotencyKey: call.key ?? crypto.randomUUID(),
  }, { token: call.token, lane: call.lane ?? "modern" });

export const setStateMcp = (call: Parameters<typeof setStateMcpRequest>[0]) => exports.default.fetch(setStateMcpRequest(call));

/** A tool error's JSON payload. */
export const toolErrorOf = async (response: Response) => {
  expect(response.status).toBe(200);
  const { result } = await readRpc(response);
  expect(result.isError).toBe(true);
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
};

/** The message's state and version as `get_message` reports them over HTTP. */
export const readState = async (token: string, inboxId: string, messageId: string) => {
  const response = await exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages/${messageId}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));
  expect(response.status).toBe(200);
  const body = await response.json() as { agent_state: string; version: number };
  return { agent_state: body.agent_state, version: body.version };
};

export interface LabelsCall {
  readonly token: string;
  readonly inboxId: string;
  readonly messageId: string;
  readonly add?: ReadonlyArray<string>;
  readonly remove?: ReadonlyArray<string>;
  /** The `Idempotency-Key` header as sent. Default: a fresh UUID. */
  readonly key?: string;
}

export const labelsRequest = (call: LabelsCall) =>
  new Request(`https://${HOST}/v1/inboxes/${call.inboxId}/messages/${call.messageId}/labels`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${call.token}`,
      "cf-connecting-ip": freshIp(),
      "content-type": "application/json",
      "idempotency-key": call.key ?? crypto.randomUUID(),
    },
    body: JSON.stringify({ ...(call.add === undefined ? {} : { add: call.add }), ...(call.remove === undefined ? {} : { remove: call.remove }) }),
  });

/** `POST …/labels` through the Worker's `fetch`. */
export const labelsHttp = (call: LabelsCall) => exports.default.fetch(labelsRequest(call));

/** The MCP `add_labels` or `remove_labels` call; `key` is the decoded `idempotencyKey` (default a fresh UUID). */
export const labelsMcpRequest = (
  tool: "add_labels" | "remove_labels",
  call: { token: string; inboxId: string; messageId: string; labels: ReadonlyArray<string>; key?: string; lane?: Lane },
) =>
  callTool(tool, {
    inboxId: call.inboxId,
    messageId: call.messageId,
    labels: call.labels,
    idempotencyKey: call.key ?? crypto.randomUUID(),
  }, { token: call.token, lane: call.lane ?? "modern" });

export const labelsMcp = (tool: "add_labels" | "remove_labels", call: Parameters<typeof labelsMcpRequest>[1]) =>
  exports.default.fetch(labelsMcpRequest(tool, call));

/** The message's labels, as `get_message` reports them over HTTP. */
export const readLabels = async (token: string, inboxId: string, messageId: string) => {
  const response = await exports.default.fetch(new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages/${messageId}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));
  expect(response.status).toBe(200);
  return ((await response.json()) as { labels: ReadonlyArray<{ name: string; added_by: string }> }).labels;
};

export interface DecisionCall {
  readonly token: string;
  readonly inboxId: string;
  readonly messageId: string;
  /** The decision fields as sent, snake_case (`summary`, `data`, `supersedes`, `state`, `labels`, `expected_version`). */
  readonly body: Record<string, unknown>;
  /** The `Idempotency-Key` header as sent. Default: a fresh UUID. */
  readonly key?: string;
}

export const decisionRequest = (call: DecisionCall) =>
  new Request(`https://${HOST}/v1/inboxes/${call.inboxId}/messages/${call.messageId}/decisions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${call.token}`,
      "cf-connecting-ip": freshIp(),
      "content-type": "application/json",
      "idempotency-key": call.key ?? crypto.randomUUID(),
    },
    body: JSON.stringify(call.body),
  });

/** `POST …/decisions` through the Worker's `fetch`. */
export const decisionHttp = (call: DecisionCall) => exports.default.fetch(decisionRequest(call));

/** The MCP `record_decision` call; `args` are the tool's own fields beyond ids and key (camelCase). */
export const decisionMcpRequest = (
  call: { token: string; inboxId: string; messageId: string; args: Record<string, unknown>; key?: string; lane?: Lane },
) =>
  callTool("record_decision", {
    inboxId: call.inboxId,
    messageId: call.messageId,
    ...call.args,
    idempotencyKey: call.key ?? crypto.randomUUID(),
  }, { token: call.token, lane: call.lane ?? "modern" });

export const decisionMcp = (call: Parameters<typeof decisionMcpRequest>[0]) => exports.default.fetch(decisionMcpRequest(call));

/** `GET …/decisions` through the Worker's `fetch`. */
export const historyHttp = (token: string, inboxId: string, messageId: string, query: Record<string, string> = {}) => {
  const search = new URLSearchParams(query).toString();
  return exports.default.fetch(new Request(
    `https://${HOST}/v1/inboxes/${inboxId}/messages/${messageId}/decisions${search === "" ? "" : `?${search}`}`,
    { headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() } },
  ));
};
