import type { D1Migration } from "@cloudflare/vitest-plugin";
import type { Env as WorkerEnv } from "../../../src/env.ts";
import type { ActProbeDO } from "./act-do.ts";
import type { FeedInboxDO } from "./feed-do.ts";
import type { FtsProbeDO } from "./fts-do.ts";

export interface ProbeEnv extends WorkerEnv {
  readonly TEST_MIGRATIONS: D1Migration[];
  readonly FEED_INBOX: DurableObjectNamespace<FeedInboxDO>;
  readonly FTS_PROBE: DurableObjectNamespace<FtsProbeDO>;
  readonly ACT_PROBE: DurableObjectNamespace<ActProbeDO>;
}
