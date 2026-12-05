// Question 5 (R8-L5): the request fingerprint of agent-actions-and-decisions.md §3
// item 4: SHA-256 over the operation, the target and the decoded body, with
// sorted keys.
import { Result, Schema } from "effect";

const Label = Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._:-]{0,63}$/));
const LabelChange = Schema.Struct({
  add: Schema.optionalKey(Schema.Array(Label)),
  remove: Schema.optionalKey(Schema.Array(Label)),
});

export const DecisionInput = Schema.Struct({
  summary: Schema.String,
  data: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  supersedes: Schema.optionalKey(Schema.String),
  state: Schema.optionalKey(Schema.Literals(["new", "processed", "ignored", "needs_human"])),
  labels: Schema.optionalKey(LabelChange),
  expected_version: Schema.optionalKey(Schema.Int),
});
export type DecisionInput = typeof DecisionInput.Type;

const decode = Schema.decodeUnknownResult(DecisionInput);

/** Label lists are sets: sorted and de-duplicated after decoding, so their order never changes the fingerprint. */
const normaliseLabels = (input: DecisionInput): DecisionInput => {
  if (input.labels === undefined) return input;
  const set = (xs: ReadonlyArray<string> | undefined) => xs === undefined ? undefined : [...new Set(xs)].sort();
  const add = set(input.labels.add);
  const remove = set(input.labels.remove);
  return { ...input, labels: { ...(add ? { add } : {}), ...(remove ? { remove } : {}) } };
};

export const decodeDecisionInput = (raw: unknown, options: { readonly labelsAsSets?: boolean } = {}) => {
  const result = decode(raw);
  if (Result.isFailure(result)) return { _tag: "Failure" as const };
  return { _tag: "Success" as const, value: options.labelsAsSets === false ? result.success : normaliseLabels(result.success) };
};

/** JSON with object keys sorted at every depth; arrays keep their order. */
export const canonicalJson = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
    : v);

export const fingerprint = async (
  operation: string, target: string, decoded: unknown, options: { readonly sortKeys?: boolean } = {},
): Promise<string> => {
  const body = options.sortKeys === false ? JSON.stringify(decoded) : canonicalJson(decoded);
  const bytes = new TextEncoder().encode(`${operation}\n${target}\n${body}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
};
