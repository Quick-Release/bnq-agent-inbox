import type { D1Migration } from "@cloudflare/vitest-plugin";
import type { Env as WorkerEnv } from "../src/env.ts";
import type { ProvisioningEntrypoint } from "../src/provisioning.ts";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      readonly TEST_MIGRATIONS: D1Migration[];
      readonly MIGRATION_TEST: D1Database;
      readonly PROVISIONING: Service<ProvisioningEntrypoint>;
      readonly PROVISIONING_UNKNOWN_CALLER: Service<ProvisioningEntrypoint>;
      readonly PROVISIONING_NO_PROPS: Service<ProvisioningEntrypoint>;
    }
    /** Types `exports` from `cloudflare:workers`: the Worker's own handlers, as a caller reaches them. */
    interface GlobalProps {
      mainModule: typeof import("../src/index.ts");
      durableNamespaces: "InboxDO";
    }
  }
}
