/**
 * The stage's Email Routing catch-all (ADR 0001): every address on the mail
 * zone's apex to the Worker, declared in `alchemy.run.ts` on the stages whose
 * `catchAll` flag is on (#132). Zone-wide Email Routing itself stays outside
 * the stack (ADR 0003).
 */
import type { StageConfig } from "./stages.ts";

/** The props of the stack's `Cloudflare.Email.CatchAll`. */
export interface CatchAllRule<WorkerName> {
  readonly zone: string;
  readonly name: string;
  readonly actions: [{ readonly type: "worker"; readonly value: [WorkerName] }];
}

/**
 * The stage's catch-all to `workerName`, or `undefined` with `catchAll` off.
 * The rule's name and props are what `skeleton` has deployed since spike
 * 0002, so turning the flag into a table row changes nothing there.
 */
export const stageCatchAll = <WorkerName>(
  config: Pick<StageConfig, "name" | "zoneId" | "catchAll">,
  workerName: WorkerName,
): CatchAllRule<WorkerName> | undefined =>
  config.catchAll
    ? { zone: config.zoneId, name: `bnq-agent-inbox ${config.name}`, actions: [{ type: "worker", value: [workerName] }] }
    : undefined;
