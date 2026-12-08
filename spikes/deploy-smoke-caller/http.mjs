// Tiny client for the agent API. Needs AGENT_URL and the token env names given per call.
export const BASE = process.env.AGENT_URL ?? "https://agent-inbox.quickcloud.dev";
export const call = async (tokenEnv, method, path, { body, headers = {} } = {}) => {
  const started = performance.now();
  const r = await fetch(BASE + path, {
    method,
    headers: { authorization: `Bearer ${process.env[tokenEnv]}`, ...(body ? { "content-type": "application/json" } : {}), ...headers },
    body: body && JSON.stringify(body),
  });
  const ms = Math.round(performance.now() - started);
  const type = r.headers.get("content-type") ?? "";
  const data = type.includes("json") ? await r.json() : new Uint8Array(await r.arrayBuffer());
  return { status: r.status, ms, headers: r.headers, data };
};
