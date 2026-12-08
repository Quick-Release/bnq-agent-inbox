// SPIKE 0007 PROBE, THROWAWAY. Never deployed from `main`.
//
// A Worker entry that wraps the real one (`src/index.ts`) for spike 0007
// (docs/spikes/0007-observability-on-the-platform.md). It was deployed to the
// `skeleton` stage only from a throwaway branch, by pointing `main` in
// alchemy.run.ts here (see `alchemy-probe.patch`), and `main` was redeployed
// afterwards.
//
// What it adds:
// - `GET /__spike0007/<action>?marker=…` with `x-spike-key` (its SHA-256 is
//   `SPIKE0007_KEY_SHA256`; the key itself lives only in Sigillo):
//   - `event`: one info-level JSON log `spike0007.test` (the Monitor's input);
//   - `worker-error`: one `console.error(JSON.stringify(…))` from the Worker;
//   - `error-shapes`: error logs of other shapes, to see how Issues groups them;
//   - `do-alarm`: arms an alarm on a throwaway `InboxDO` that logs at error
//     level from `alarm()`, then deletes its storage.
// - `email()`: mail to `spike0007-cpu-burn@<domain>` burns CPU until the
//   platform kills the invocation. Everything else goes to the real handler.
import worker, { InboxDO as RealInboxDO } from "../../src/index.ts";
import type { Env, IngestMessage } from "../../src/env.ts";

export { InboxDeletionWorkflow, ProvisioningEntrypoint } from "../../src/index.ts";

const PROBE_PREFIX = "/__spike0007/";
const CPU_BURN_LOCAL_PART = "spike0007-cpu-burn";
const ALARM_KEY = "spike0007-alarm-marker";

type ProbeEnv = Env & { readonly SPIKE0007_KEY_SHA256?: string };

export class InboxDO extends RealInboxDO {
  async spikeArmAlarm(marker: string): Promise<void> {
    await this.ctx.storage.put(ALARM_KEY, marker);
    await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  override async alarm(): Promise<void> {
    const marker = await this.ctx.storage.get<string>(ALARM_KEY);
    if (marker === undefined) return super.alarm();
    console.error(JSON.stringify({ event: "spike0007.do-alarm-error", marker }));
    await this.ctx.storage.deleteAll();
  }
}

const sha256Hex = async (value: string) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

const probe = async (request: Request, env: ProbeEnv, url: URL): Promise<Response> => {
  const key = request.headers.get("x-spike-key") ?? "";
  if (!env.SPIKE0007_KEY_SHA256 || !key || (await sha256Hex(key)) !== env.SPIKE0007_KEY_SHA256) {
    return new Response("not found", { status: 404 });
  }
  const marker = (url.searchParams.get("marker") ?? "none").slice(0, 64);
  switch (url.pathname.slice(PROBE_PREFIX.length)) {
    case "event":
      console.log(JSON.stringify({ event: "spike0007.test", marker }));
      return Response.json({ ok: true, action: "event", marker });
    case "worker-error":
      console.error(JSON.stringify({ event: "spike0007.worker-error", marker }));
      return Response.json({ ok: true, action: "worker-error", marker });
    // How Issues groups error logs (second probe deploy): does the event name split issues?
    case "error-shapes":
      // Same keys as `worker-error`, another event name.
      console.error(JSON.stringify({ event: "spike0007.other-event", marker }));
      // Event name as a separate first argument.
      console.error("spike0007.named-a", JSON.stringify({ marker }));
      console.error("spike0007.named-b", JSON.stringify({ marker }));
      // An Error object whose message is the event name.
      console.error(new Error("spike0007.error-object"));
      // Warn level, for contrast (should not be an occurrence).
      console.warn(JSON.stringify({ event: "spike0007.warn", marker }));
      return Response.json({ ok: true, action: "error-shapes", marker });
    // Third probe deploy: shapes that might keep both indexed fields and one issue per event.
    case "error-shapes-2":
      // A `message` key holding the event name.
      console.error(JSON.stringify({ message: "spike0007.msg-a", event: "spike0007.msg-a", marker }));
      console.error(JSON.stringify({ message: "spike0007.msg-b", event: "spike0007.msg-b", marker }));
      // An object, not a string.
      console.error({ event: "spike0007.obj-a", marker });
      console.error({ event: "spike0007.obj-b", marker });
      return Response.json({ ok: true, action: "error-shapes-2", marker });
    case "do-alarm": {
      const stub = env.INBOX.jurisdiction("eu").get(env.INBOX.jurisdiction("eu").idFromName(`spike0007-${marker}`));
      await (stub as unknown as InboxDO).spikeArmAlarm(marker);
      return Response.json({ ok: true, action: "do-alarm", marker });
    }
    default:
      return new Response("not found", { status: 404 });
  }
};

const burnCpu = () => {
  // Busy loop until the runtime ends the invocation at its CPU limit.
  let x = 0;
  for (;;) x = (x * 1103515245 + 12345) % 2147483648;
};

export default {
  fetch: (request, env, ctx) => {
    const url = new URL(request.url);
    return url.pathname.startsWith(PROBE_PREFIX) ? probe(request, env, url) : worker.fetch!(request, env, ctx);
  },
  email: async (message, env) => {
    if (message.to.toLowerCase().startsWith(`${CPU_BURN_LOCAL_PART}@`)) {
      console.log(JSON.stringify({ event: "spike0007.cpu-burn-start" }));
      burnCpu();
    }
    return worker.email!(message, env);
  },
  queue: (batch, env) => worker.queue!(batch, env),
  scheduled: (controller, env) => worker.scheduled!(controller, env),
} satisfies ExportedHandler<ProbeEnv, IngestMessage>;
