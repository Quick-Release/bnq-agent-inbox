import type { D1Migration } from "@cloudflare/vitest-plugin";
import type { Env as WorkerEnv } from "../src/env.ts";
import type { ProvisioningEntrypoint } from "../src/provisioning.ts";

declare global {
  namespace Cloudflare {
    interface Env extends WorkerEnv {
      readonly TEST_MIGRATIONS: D1Migration[];
      readonly PROVISIONING: Service<ProvisioningEntrypoint>;
      readonly PROVISIONING_UNKNOWN_CALLER: Service<ProvisioningEntrypoint>;
      readonly PROVISIONING_NO_PROPS: Service<ProvisioningEntrypoint>;
    }
  }
}
