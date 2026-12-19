/** Setup for the act suites (spec #36): an inbox delivering mail, principals with grants, and act calls on both doors. */
import { createExecutionContext, type env } from "cloudflare:test";
import worker from "../src/index.ts";
import { exports } from "cloudflare:workers";
import { expect } from "vitest";
import { deliverRaw, plainMail, readableInbox } from "./agent-mail-helpers.ts";
import { freshIp, HOST } from "./agent-test-helpers.ts";
import { callTool, type Lane, readRpc } from "./mcp-test-helpers.ts";

export { SENDER } from "./agent-mail-helpers.ts";

export type Scopes = ReadonlyArray<"read" | "act" | "delete">;

/** An inbox delivering mail from `SENDER`, one delivered message, and a principal with `scopes` on the inbox. */
export const actableInbox = async (scopes: Scopes = ["read", "act"]) => {
  const { org, inbox, reader: actor } = await readableInbox(scopes);
  const messageId = await deliver(inbox.address);
  return { org, inbox, actor, messageId };
};

/** Delivers one plain message to `address` through the mail handlers; returns its id. */
export const deliver = (address: string, subject = "Hello") => deliverRaw(address, plainMail(address, subject, "Body"));

/** A `POST` act on one message (`/state`, `/labels`, `/decisions`); `key` is the `Idempotency-Key` as sent, `null` for none. */
const actRequest = (token: string, inboxId: string, messageId: string, act: string, body: unknown, key: string | null | undefined) =>
  new Request(`https://${HOST}/v1/inboxes/${inboxId}/messages/${messageId}/${act}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "cf-connecting-ip": freshIp(),
      "content-type": "application/json",
      ...(key === null ? {} : { "idempotency-key": key ?? crypto.randomUUID() }),
    },
    body: JSON.stringify(body),
  });

/** `GET` on the agent API as `token`. */
const getHttp = (token: string, path: string) =>
  exports.default.fetch(new Request(`https://${HOST}${path}`, {
    headers: { authorization: `Bearer ${token}`, "cf-connecting-ip": freshIp() },
  }));

/** The message as `get_message` reports it over HTTP. */
const readMessage = async (token: string, inboxId: string, messageId: string) => {
  const response = await getHttp(token, `/v1/inboxes/${inboxId}/messages/${messageId}`);
  expect(response.status).toBe(200);
  return await response.json() as { agent_state: string; version: number; labels: ReadonlyArray<{ name: string; added_by: string }> };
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
  actRequest(call.token, call.inboxId, call.messageId, "state",
    { state: call.state, ...(call.expectedVersion === undefined ? {} : { expected_version: call.expectedVersion }) }, call.key);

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
  const { agent_state, version } = await readMessage(token, inboxId, messageId);
  return { agent_state, version };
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
  actRequest(call.token, call.inboxId, call.messageId, "labels",
    { ...(call.add === undefined ? {} : { add: call.add }), ...(call.remove === undefined ? {} : { remove: call.remove }) }, call.key);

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
export const readLabels = async (token: string, inboxId: string, messageId: string) =>
  (await readMessage(token, inboxId, messageId)).labels;

export interface DecisionCall {
  readonly token: string;
  readonly inboxId: string;
  readonly messageId: string;
  /** The decision fields as sent, snake_case (`summary`, `data`, `supersedes`, `state`, `labels`, `expected_version`). */
  readonly body: Record<string, unknown>;
  /** The `Idempotency-Key` header as sent. Default: a fresh UUID. */
  readonly key?: string;
}

export const decisionRequest = (call: DecisionCall) => actRequest(call.token, call.inboxId, call.messageId, "decisions", call.body, call.key);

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
  return getHttp(token, `/v1/inboxes/${inboxId}/messages/${messageId}/decisions${search === "" ? "" : `?${search}`}`);
};

export interface DeleteCall {
  readonly token: string;
  readonly inboxId: string;
  readonly messageId: string;
  /** Sent as `expected_version`; `undefined` sends none. */
  readonly expectedVersion?: number;
  /** The `Idempotency-Key` header as sent; `null` sends none. Default: a fresh UUID. */
  readonly key?: string | null;
}

/** `DELETE /v1/inboxes/:inboxId/messages/:messageId?expected_version=…` (agent deletion, ADR 0018). */
export const deleteRequest = (call: DeleteCall) =>
  new Request(
    `https://${HOST}/v1/inboxes/${call.inboxId}/messages/${call.messageId}` +
      (call.expectedVersion === undefined ? "" : `?expected_version=${call.expectedVersion}`),
    {
      method: "DELETE",
      headers: {
        authorization: `Bearer ${call.token}`,
        "cf-connecting-ip": freshIp(),
        ...(call.key === null ? {} : { "idempotency-key": call.key ?? crypto.randomUUID() }),
      },
    },
  );

/** `DELETE …/messages/:messageId` through the Worker's `fetch`. */
export const deleteHttp = (call: DeleteCall) => exports.default.fetch(deleteRequest(call));

/** The MCP `delete_message` call; `key` is the decoded `idempotencyKey` (default a fresh UUID). */
export const deleteMcpRequest = (call: Omit<DeleteCall, "key"> & { readonly key?: string; readonly lane?: Lane }) =>
  callTool("delete_message", {
    inboxId: call.inboxId,
    messageId: call.messageId,
    ...(call.expectedVersion === undefined ? {} : { expectedVersion: call.expectedVersion }),
    idempotencyKey: call.key ?? crypto.randomUUID(),
  }, { token: call.token, lane: call.lane ?? "modern" });

export const deleteMcp = (call: Parameters<typeof deleteMcpRequest>[0]) => exports.default.fetch(deleteMcpRequest(call));
