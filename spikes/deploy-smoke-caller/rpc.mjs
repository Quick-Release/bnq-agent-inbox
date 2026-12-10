// Calls one provisioning method through the smoke caller Worker.
// Needs SMOKE_CALLER_URL and AGENT_API_SMOKE_PROBE_KEY (the key the caller was deployed with; README).
export const ctx = () => ({
  schemaVersion: 1,
  organizationId: process.env.SMOKE_ORG ?? "smoke-org-agent-api",
  actorUserId: "smoke-operator",
  actorRole: "owner",
  impersonating: false,
  requestId: crypto.randomUUID(),
});

/**
 * One provisioning call. A Cloudflare error page instead of JSON (a 404
 * "Page not found", code 1472, or a 500) means the caller did not run on that
 * edge yet, which went on for minutes after a deploy (2026-12-10): retry, with
 * the same requestId, so a create is never repeated.
 */
export const rpc = async (method, input, attempts = 15) => {
  const started = performance.now();
  const context = ctx();
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(process.env.SMOKE_CALLER_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${process.env.AGENT_API_SMOKE_PROBE_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ method, ctx: context, input: { schemaVersion: 1, ...input } }),
    });
    const text = await r.text();
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      const title = text.match(/<title>([^<]*)<\/title>/)?.[1]?.trim();
      if (attempt >= attempts) throw new Error(`${method}: ${r.status} ${JSON.stringify(title)}, ${attempts} attempts`);
      console.error(`retry ${method}: ${r.status} ${JSON.stringify(title)}`);
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      continue;
    }
    return { status: r.status, wallMs: Math.round(performance.now() - started), ...body };
  }
};
