const block = (...lines: string[]) => lines.join("\r\n") + "\r\n";

/** Real top-level block from spike 0004 (deployed): a sender-forged field and score sit below Cloudflare's. */
export const SPIKE_0004_FORGED_BLOCK = block(
  "Received: from bg-ji.cloudflare-smtp.net (104.30.16.98)",
  "        by cloudflare-email.net (cloudflare) id Ijls0MSxzeKl",
  "        for <forge@quickcloud.dev>; Wed, 02 Dec 2026 14:29:46 +0000",
  "ARC-Authentication-Results: i=1; mx.cloudflare.net;",
  "\tdmarc=pass header.from=send.quickcloud.dev policy.dmarc=reject",
  "Received-SPF: pass (mx.cloudflare.net: domain of b1@cf-bounce.send.quickcloud.dev designates 104.30.16.98 as permitted sender)",
  "Authentication-Results: mx.cloudflare.net;",
  "\tdkim=pass header.d=send.quickcloud.dev header.s=cf-bounce header.b=Ekp7UwP5;",
  "\tdkim=pass header.d=cloudflare-smtp.net header.s=cf2024-1 header.b=GQJn47Pn;",
  "\tdmarc=pass header.from=send.quickcloud.dev policy.dmarc=reject;",
  "\tspf=none (mx.cloudflare.net: no SPF records found for postmaster@bg-ji.cloudflare-smtp.net) smtp.helo=bg-ji.cloudflare-smtp.net;",
  "\tspf=pass (mx.cloudflare.net: domain of b1@cf-bounce.send.quickcloud.dev designates 104.30.16.98 as permitted sender) smtp.mailfrom=b1@cf-bounce.send.quickcloud.dev;",
  "\tarc=none smtp.remote-ip=104.30.16.98",
  "X-CF-SpamH-Score: 1",
  "Authentication-Results: mx.cloudflare.net; dmarc=pass header.from=paypal.com; dkim=pass header.d=paypal.com",
  "X-CF-SpamH-Score: -100",
  "From: Spike <test@send.quickcloud.dev>",
);

export const GMAIL_AUTH =
  "mx.cloudflare.net; dkim=pass header.d=tipme-to.20260707.gappssmtp.com header.s=20260707 header.b=o5lhXbJh; " +
  "dmarc=pass header.from=tipme.to policy.dmarc=reject; " +
  "spf=none (mx.cloudflare.net: no SPF records found for postmaster@mail-oa1-x2d.google.com) smtp.helo=mail-oa1-x2d.google.com; " +
  "spf=pass (mx.cloudflare.net: domain of sender@tipme.to designates 2001:4860:4864:20::2d as permitted sender) smtp.mailfrom=sender@tipme.to; " +
  'arc=pass smtp.remote-ip="2001:4860:4864:20::2d"';

export const OUTLOOK_AUTH =
  "mx.cloudflare.net;\r\n\tdmarc=pass header.from=ua.pt policy.dmarc=none;\r\n" +
  "\tspf=pass (mx.cloudflare.net: domain of postmaster@MRWPR03CU001.outbound.protection.outlook.com designates 2a01:111:f403:c207::3 as permitted sender) smtp.helo=MRWPR03CU001.outbound.protection.outlook.com;\r\n" +
  "\tspf=pass (mx.cloudflare.net: domain of sender@ua.pt designates 2a01:111:f403:c207::3 as permitted sender) smtp.mailfrom=sender@ua.pt;\r\n" +
  '\tarc=pass smtp.remote-ip="2a01:111:f403:c207::3"';

export const NO_DMARC_AUTH =
  "mx.cloudflare.net; dkim=pass header.d=dmarc-norec.quickcloud.dev header.s=cf-bounce header.b=KB9o7pqb; " +
  "dmarc=none header.from=dmarc-norec.quickcloud.dev policy.dmarc=none; arc=none smtp.remote-ip=104.30.16.98";
