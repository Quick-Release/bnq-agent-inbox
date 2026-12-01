// Spike 0001: observe Email Routing → Worker behaviour on quickcloud.dev.
// Behaviour is chosen by the recipient's local part:
//   accept-*  log and accept
//   reject-*  setReject with a generic reason
//   failN-*   throw for the first N attempts (default 1), then accept
//   big-*     read the full stream, log size and timing
// Every invocation writes one JSON record to R2 (log/...) and the console.

interface Env { RAW: R2Bucket }

const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha = async (data: ArrayBuffer | Uint8Array) => hex(await crypto.subtle.digest("SHA-256", data));
const TRANSIT = /^(received|arc-[a-z-]+|authentication-results|x-[a-z0-9-]+|dkim-signature|return-path|delivered-to|cf-[a-z-]+):/i;

function splitMessage(bytes: Uint8Array) {
  const text = new TextDecoder("latin1").decode(bytes);
  const i = text.indexOf("\r\n\r\n");
  const headerText = i < 0 ? text : text.slice(0, i);
  const body = i < 0 ? new Uint8Array() : bytes.slice(i + 4);
  const unfolded = headerText.replace(/\r\n[ \t]+/g, " ").split("\r\n");
  return { unfolded, body };
}

export default {
  async email(message: ForwardableEmailMessage, env: Env, ctx: ExecutionContext) {
    const started = Date.now();
    const to = message.to;
    const local = to.split("@")[0].toLowerCase();
    const headers = [...message.headers].map(([k, v]) => [k, v.slice(0, 400)]);
    const messageId = message.headers.get("message-id") ?? "";
    const rec: Record<string, unknown> = {
      at: new Date().toISOString(), to, from: message.from, rawSize: message.rawSize, messageId, headers,
    };
    let action = "accept";
    try {
      const bytes = new Uint8Array(await new Response(message.raw).arrayBuffer());
      rec.readMs = Date.now() - started;
      rec.readBytes = bytes.byteLength;
      const { unfolded, body } = splitMessage(bytes);
      rec.rawLineHeaders = unfolded.map((h) => h.split(":")[0]);
      rec.shaRaw = await sha(bytes);
      rec.shaBody = await sha(body);
      rec.shaNonTransit = await sha(new TextEncoder().encode(unfolded.filter((h) => !TRANSIT.test(h)).join("\n") + "\n") );
      const key = `${to}/${messageId || "no-id"}`;
      if (bytes.byteLength < 1_048_576) {
        const rawKey = `raw/${encodeURIComponent(key)}/${rec.at}.eml`;
        await env.RAW.put(rawKey, bytes);
        rec.rawKey = rawKey;
      }
      const fail = /^fail(\d*)-/.exec(local);
      if (fail) {
        const n = Number(fail[1] || 1);
        const ak = `attempts/${encodeURIComponent(key)}`;
        const prev = Number((await (await env.RAW.get(ak))?.text()) ?? "0");
        await env.RAW.put(ak, String(prev + 1));
        rec.attempt = prev + 1;
        if (prev < n) { action = "throw"; }
      } else if (local.startsWith("reject-")) {
        action = "reject";
      } else if (local.startsWith("big-")) {
        action = "accept-big";
      }
    } catch (e) {
      rec.error = String(e);
      action = "throw-error";
    }
    rec.action = action;
    rec.totalMs = Date.now() - started;
    console.log(JSON.stringify(rec));
    await env.RAW.put(`log/${rec.at}-${crypto.randomUUID().slice(0, 8)}.json`, JSON.stringify(rec));
    if (action === "reject") message.setReject("Address not accepted (spike test)");
    if (action.startsWith("throw")) throw new Error(`spike: deliberate temporary failure (${action})`);
  },
};
