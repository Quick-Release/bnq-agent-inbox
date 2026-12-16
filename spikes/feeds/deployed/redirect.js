// Spike 0009, part 2: answers 301 with a fixed Location per key, so the probe
// Worker (on workers.dev) reaches it through a temporary route on the test zone and can see what fetch() does with a redirect to a private host. Issues
// redirects only (proxies nothing); deleted with the probe.
const ZONE = "quickcloud.dev";
const TO = {
  "name-10": `https://ssrf-spike-10-0-0-1.${ZONE}/`,
  "name-127": `https://ssrf-spike-127-0-0-1.${ZONE}/`,
  "name-169": `http://ssrf-spike-169-254-169-254.${ZONE}/latest/meta-data/`,
  "name-v6-loopback": `https://ssrf-spike-v6-loopback.${ZONE}/`,
  "literal-169": "http://169.254.169.254/latest/meta-data/",
  "literal-127": "https://127.0.0.1/",
  "sslip-127": "https://127-0-0-1.sslip.io/",
  public: "https://example.com/",
};
export default {
  fetch(request) {
    const key = new URL(request.url).pathname.replace(/^\/to\//, "");
    const to = TO[key];
    return to ? new Response(null, { status: 301, headers: { location: to } }) : new Response("not found", { status: 404 });
  },
};
