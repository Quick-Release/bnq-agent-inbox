/**
 * The Worker's observability block (ADR 0011). Every stage gets the same
 * block; `redactQueryString` comes from the stage table, where it is on for
 * every stage. Only type imports, so the tests read it without Alchemy's runtime.
 */
import type { WorkerObservability } from "@alchemy.run/cloudflare/Workers";
import type { StageConfig } from "./stages.ts";

/**
 * - Invocation logs on, head sampling at 1 (pinned at both levels the API
 *   takes, the Worker's and the logs'): sampling drops whole invocations,
 *   our events with them, so the `> 0` Monitors would miss failures and the
 *   heartbeat would raise false alarms (#86).
 * - Workers Issues: error-level events and failed invocations.
 * - The query string redacted, so an agent's search text (`q`) and sender
 *   filter (`from=`) never reach Workers Logs or Traces.
 * - Traces pinned off: a future compatibility date turns them on with
 *   `enabled`, and email spans would store the sender and recipient.
 */
export const workerObservability = (config: Pick<StageConfig, "redactQueryString">): WorkerObservability => ({
  enabled: true,
  headSamplingRate: 1,
  logs: { enabled: true, invocationLogs: true, headSamplingRate: 1 },
  issues: { enabled: true },
  traces: { enabled: false },
  redactQueryString: config.redactQueryString,
});
