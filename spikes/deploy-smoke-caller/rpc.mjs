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

export const rpc = async (method, input) => {
  const started = performance.now();
  const r = await fetch(process.env.SMOKE_CALLER_URL, {
    method: "POST",
    headers: { authorization: `Bearer ${process.env.AGENT_API_SMOKE_PROBE_KEY}`, "content-type": "application/json" },
    body: JSON.stringify({ method, ctx: ctx(), input: { schemaVersion: 1, ...input } }),
  });
  const body = await r.json();
  return { status: r.status, wallMs: Math.round(performance.now() - started), ...body };
};
