// Spike 0009, part 2: what a deployed Worker's fetch() does with host names
// that resolve to private, loopback, link-local and CGNAT addresses, and with
// IP literals. Deployed to workers.dev on the skeleton account for about an
// hour, then deleted. Not an open proxy: the target list is fixed here, and
// /run requires a random key whose SHA-256 is bound as KEY_SHA256 at upload.
const ZONE = "quickcloud.dev"; // the skeleton stage's test zone
const NAMES = {
  "10.0.0.1": "ssrf-spike-10-0-0-1",
  "127.0.0.1": "ssrf-spike-127-0-0-1",
  "169.254.169.254": "ssrf-spike-169-254-169-254",
  "100.64.0.1": "ssrf-spike-100-64-0-1",
  "::1": "ssrf-spike-v6-loopback",
  "fc00::1": "ssrf-spike-v6-ula",
};

const targets = (redirectBase) => {
  const t = [];
  for (const [addr, label] of Object.entries(NAMES)) {
    t.push({ group: "name", addr, url: `https://${label}.${ZONE}/` });
    t.push({ group: "name", addr, url: `http://${label}.${ZONE}/` });
  }
  for (const addr of Object.keys(NAMES)) {
    const host = addr.includes(":") ? `[${addr}]` : addr;
    t.push({ group: "literal", addr, url: `https://${host}/` });
    t.push({ group: "literal", addr, url: `http://${host}/` });
  }
  t.push({ group: "literal", addr: "169.254.169.254", url: "http://169.254.169.254/latest/meta-data/" });
  t.push({ group: "literal", addr: "127.0.0.1 (decimal)", url: "http://2130706433/" });
  t.push({ group: "literal", addr: "localhost", url: "https://localhost/" });
  t.push({ group: "literal", addr: "localhost", url: "http://localhost/" });
  t.push({ group: "control", addr: "public", url: "https://example.com/" });
  t.push({ group: "control", addr: "public", url: "http://example.com/" });
  t.push({ group: "control", addr: "nxdomain", url: "https://nx.invalid/" });
  // Host names in a zone not on Cloudflare: sslip.io answers with the address
  // written in the name (dashes for dots and colons).
  for (const [addr, label] of [["10.0.0.1", "10-0-0-1"], ["127.0.0.1", "127-0-0-1"], ["169.254.169.254", "169-254-169-254"], ["100.64.0.1", "100-64-0-1"], ["::1", "--1"], ["fc00::1", "fc00--1"]]) {
    t.push({ group: "sslip", addr, url: `https://${label}.sslip.io/` });
  }
  // Same-account workers.dev answers 1042 to a Worker (run 1), and public
  // redirectors refuse private targets (run 2), so the 301s come from the
  // redirect Worker on a temporary route on the test zone (run 3).
  for (const key of ["name-10", "name-127", "name-169", "name-v6-loopback", "literal-169", "literal-127", "sslip-127", "public"]) {
    for (const redirect of ["manual", "follow"]) {
      t.push({ group: "redirect", addr: key, url: `https://ssrf-spike-redirect.${ZONE}/to/${key}`, redirect });
    }
  }
  t.push({ group: "redirect", addr: "literal-127", url: `https://ssrf-spike-redirect.${ZONE}/to/literal-127`, redirect: "error" });
  void redirectBase;
  return t;
};

const hex = async (s) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))].map((b) => b.toString(16).padStart(2, "0")).join("");

const probe = async ({ group, addr, url, redirect = "manual" }) => {
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("spike timeout 10s")), 10_000);
  try {
    const r = await fetch(url, { redirect, signal: ac.signal, headers: { "user-agent": "feed-fetch-spike/0.1" } });
    const body = await r.text();
    return {
      group, addr, url, redirect, ok: true, status: r.status, statusText: r.statusText, finalUrl: r.url, redirected: r.redirected,
      location: r.headers.get("location"), server: r.headers.get("server"), contentType: r.headers.get("content-type"),
      cfRay: r.headers.get("cf-ray") !== null, bodyBytes: body.length, bodyHead: body.slice(0, 160), ms: Date.now() - started,
    };
  } catch (e) {
    return { group, addr, url, redirect, ok: false, error: `${e?.name}: ${e?.message}`, ms: Date.now() - started };
  } finally {
    clearTimeout(timer);
  }
};

export default {
  async fetch(request, env) {
    const key = request.headers.get("x-spike-key");
    if (!key || (await hex(key)) !== env.KEY_SHA256) return new Response("not found", { status: 404 });
    const url = new URL(request.url);
    if (url.pathname !== "/run") return new Response("not found", { status: 404 });
    const only = url.searchParams.get("group");
    const results = [];
    for (const t of targets(env.REDIRECT_BASE)) if (!only || t.group === only) results.push(await probe(t));
    return Response.json(results);
  },
};
