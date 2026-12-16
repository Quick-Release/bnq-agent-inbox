// Spike 0009, part 1: parse a feed corpus with feedsmith and with bare
// fast-xml-parser inside workerd, time each parse, and run item HTML through
// the product's HTML-to-text path (src/parse.ts, via an HTML-only message).
// Prints one JSON line per result, prefixed "RESULT ", for the write-up.
import { XMLParser } from "fast-xml-parser";
import { parseFeed } from "feedsmith";
import { describe, expect, it } from "vitest";
import { parseMessage } from "../../../src/parse.ts";

const fixtures = import.meta.glob("./fixtures/**/*.{xml,json}", { query: "?raw", import: "default", eager: true }) as Record<
  string,
  string
>;

const out = (o: unknown) => console.log(`RESULT ${JSON.stringify(o)}`);

/** Median wall time of `runs` calls, in ms. */
const time = (fn: () => unknown, runs: number): number => {
  const ts: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    fn();
    ts.push(performance.now() - t);
  }
  ts.sort((a, b) => a - b);
  return +ts[Math.floor(ts.length / 2)]!.toFixed(2);
};

const len = (v: unknown): number | undefined => (typeof v === "string" ? v.length : undefined);

/** One item from feedsmith's output, reduced to the fields the spec needs. */
const summarise = (format: string, item: any) => {
  if (format === "rss" || format === "rdf") {
    return {
      id: item.guid?.value,
      idIsPermaLink: item.guid?.isPermaLink,
      link: item.link,
      title: item.title,
      date: item.pubDate ?? item.dc?.date,
      contentLen: len(item.content?.encoded),
      summaryLen: len(item.description),
      enclosures: item.enclosures?.map((e: any) => ({ url: e.url, type: e.type, length: e.length })),
      xmlBase: item.xml?.base,
    };
  }
  if (format === "atom") {
    return {
      id: item.id,
      link: (item.links ?? []).find((l: any) => !l.rel || l.rel === "alternate")?.href,
      title: item.title,
      date: item.published ?? item.updated,
      updated: item.updated,
      contentType: item.content?.type,
      contentLen: len(item.content?.value),
      contentSrc: item.content?.src,
      summaryLen: len(item.summary?.value ?? item.summary),
      enclosures: (item.links ?? []).filter((l: any) => l.rel === "enclosure").map((l: any) => ({ url: l.href, type: l.type, length: l.length })),
      xmlBase: item.xml?.base,
    };
  }
  return {
    id: item.id,
    idType: typeof item.id,
    link: item.url,
    title: item.title,
    date: item.date_published ?? item.datePublished,
    contentLen: len(item.content_html ?? item.contentHtml) ?? len(item.content_text ?? item.contentText),
    summaryLen: len(item.summary),
    enclosures: (item.attachments ?? []).map((a: any) => ({ url: a.url, type: a.mime_type ?? a.mimeType })),
    keys: Object.keys(item),
  };
};

const itemsOf = (format: string, feed: any): any[] => (format === "atom" ? (feed.entries ?? []) : (feed.items ?? []));

const htmlOnlyMessage = (html: string): ArrayBuffer => {
  const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(html)));
  const raw = `From: a@example.org\r\nTo: b@example.org\r\nSubject: t\r\nContent-Type: text/html; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n${b64.replace(/.{76}/g, "$&\r\n")}\r\n`;
  return new TextEncoder().encode(raw).buffer as ArrayBuffer;
};

describe("workerd timers", () => {
  it("performance.now advances during synchronous CPU work", () => {
    const t = performance.now();
    let x = 0;
    for (let i = 0; i < 2e7; i++) x += i % 7;
    const dt = performance.now() - t;
    out({ probe: "timer", busyLoopMs: dt, x: x > 0 });
  });
});

describe("feedsmith", () => {
  for (const [path, text] of Object.entries(fixtures)) {
    const name = path.replace("./fixtures/", "");
    it(name, () => {
      const bytes = new TextEncoder().encode(text).byteLength;
      let result: any;
      try {
        result = parseFeed(text);
      } catch (e: any) {
        out({ lib: "feedsmith", name, bytes, ok: false, error: `${e?.name}: ${String(e?.message).slice(0, 160)}` });
        return;
      }
      const items = itemsOf(result.format, result.feed);
      const runs = bytes > 1_000_000 ? 5 : 20;
      const ms = time(() => parseFeed(text), runs);
      const first = items[0] ? summarise(result.format, items[0]) : undefined;
      const longestTitle = Math.max(0, ...items.map((i: any) => (typeof i.title === "string" ? i.title.length : 0)));
      out({
        lib: "feedsmith",
        name,
        bytes,
        ok: true,
        format: result.format,
        items: items.length,
        ms,
        feedXmlBase: result.feed.xml?.base,
        feedTitle: result.feed.title,
        feedLink: result.feed.link ?? result.feed.links?.find((l: any) => l.rel === "alternate")?.href ?? result.feed.home_page_url,
        first,
        second: items[1] ? summarise(result.format, items[1]) : undefined,
        longestTitle,
      });
    });
  }
});

describe("fast-xml-parser (processEntities: false)", () => {
  for (const [path, text] of Object.entries(fixtures)) {
    const name = path.replace("./fixtures/", "");
    if (name.endsWith(".json")) continue;
    for (const [label, opts] of [
      ["fxp-entities-off", { processEntities: false, htmlEntities: false, ignoreAttributes: false }],
      ["fxp-defaults", { ignoreAttributes: false }],
    ] as const) {
      it(`${label} ${name}`, () => {
        const bytes = new TextEncoder().encode(text).byteLength;
        const parser = new XMLParser(opts);
        let doc: any;
        try {
          doc = parser.parse(text);
        } catch (e: any) {
          out({ lib: label, name, bytes, ok: false, error: `${e?.name}: ${String(e?.message).slice(0, 160)}` });
          return;
        }
        const ms = time(() => new XMLParser(opts).parse(text), bytes > 1_000_000 ? 5 : 20);
        const item = doc?.rss?.channel?.item;
        const first = Array.isArray(item) ? item[0] : item;
        const title = first?.title ?? doc?.feed?.entry?.[0]?.title;
        out({
          lib: label,
          name,
          bytes,
          ok: true,
          ms,
          firstTitleLen: typeof title === "string" ? title.length : undefined,
          firstTitle: typeof title === "string" ? title.slice(0, 60) : title,
          firstDescLen: typeof first?.description === "string" ? first.description.length : undefined,
        });
      });
    }
  }
});

describe("XML validation before parsing (fast-xml-parser XMLValidator)", () => {
  it("validates each XML fixture", async () => {
    const { XMLValidator } = await import("fast-xml-parser");
    for (const [path, text] of Object.entries(fixtures)) {
      const name = path.replace("./fixtures/", "");
      if (name.endsWith(".json")) continue;
      const r = XMLValidator.validate(text);
      const ms = time(() => XMLValidator.validate(text), 3);
      out({ lib: "fxp-validate", name, valid: r === true, err: r === true ? undefined : (r as any).err?.msg?.slice(0, 120), ms });
    }
  });
});

describe("item HTML through the product converter", () => {
  it("converts content of the first items", async () => {
    for (const name of ["real/wordpress-rss.xml", "real/rust-atom.xml", "real/daringfireball.json", "synthetic-no-guid.rss.xml", "synthetic-xml-base.atom.xml"]) {
      const text = fixtures[`./fixtures/${name}`];
      if (!text) {
        out({ probe: "htmlToText", name, skipped: "fixture missing" });
        continue;
      }
      const { format, feed } = parseFeed(text) as any;
      const item = itemsOf(format, feed)[0];
      const html: string = item.content?.encoded ?? item.content?.value ?? item.content_html ?? item.contentHtml ?? item.description ?? "";
      const t = performance.now();
      const parsed = await parseMessage(htmlOnlyMessage(html));
      const ms = performance.now() - t;
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      out({
        probe: "htmlToText",
        name,
        htmlLen: html.length,
        textLen: parsed.text?.length,
        contentKind: typeof item.content,
        textSource: parsed.textSource,
        ms: +ms.toFixed(2),
        hasTags: /<[a-z][^>]*>/i.test(parsed.text ?? ""),
        hasScriptText: (parsed.text ?? "").includes("alert(1)"),
        sample: parsed.text?.slice(0, 240),
        htmlSample: html.slice(0, 120),
      });
    }
  });
});
