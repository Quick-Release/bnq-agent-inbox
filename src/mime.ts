/**
 * Minimal MIME header handling for the skeleton. Real parsing (postal-mime,
 * attachments, encodings) comes with feature 03.
 */

export interface SplitMessage {
  readonly headers: ReadonlyArray<readonly [name: string, value: string]>;
  readonly body: Uint8Array;
}

const findHeaderEnd = (raw: Uint8Array): number => {
  for (let i = 0; i + 3 < raw.length; i++) {
    if (raw[i] === 13 && raw[i + 1] === 10 && raw[i + 2] === 13 && raw[i + 3] === 10) return i;
  }
  for (let i = 0; i + 1 < raw.length; i++) {
    if (raw[i] === 10 && raw[i + 1] === 10) return i;
  }
  return raw.length;
};

export const splitMessage = (raw: Uint8Array): SplitMessage => {
  const end = findHeaderEnd(raw);
  const headerText = new TextDecoder().decode(raw.subarray(0, end));
  const crlf = raw[end] === 13;
  const body = raw.subarray(Math.min(raw.length, end + (crlf ? 4 : 2)));
  const headers: Array<[string, string]> = [];
  for (const line of headerText.split(/\r?\n/)) {
    if (/^[ \t]/.test(line) && headers.length > 0) {
      const last = headers[headers.length - 1]!;
      last[1] += " " + line.trim();
      continue;
    }
    const colon = line.indexOf(":");
    if (colon > 0) headers.push([line.slice(0, colon).trim(), line.slice(colon + 1).trim()]);
  }
  return { headers, body };
};

export const header = (m: SplitMessage, name: string): string | undefined =>
  m.headers.find(([n]) => n.toLowerCase() === name.toLowerCase())?.[1];

/**
 * Originator headers that go into the duplicate key (ADR 0005). Transit
 * headers (`Received`, `Received-SPF`, `ARC-*`, `Authentication-Results`,
 * `DKIM-Signature`, provider headers) are left out because they change on
 * every redelivery.
 */
const KEY_HEADERS = ["from", "date", "message-id", "subject", "to", "cc"] as const;

const hex = (buf: ArrayBuffer): string =>
  [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const duplicateKey = async (envelopeFrom: string, m: SplitMessage): Promise<string> => {
  const parts = [envelopeFrom.toLowerCase()];
  for (const name of KEY_HEADERS) {
    const values = m.headers.filter(([n]) => n.toLowerCase() === name).map(([, v]) => v);
    parts.push(`${name}:${values.join("\u0000")}`);
  }
  const head = new TextEncoder().encode(parts.join("\n") + "\n\n");
  const all = new Uint8Array(head.length + m.body.length);
  all.set(head, 0);
  all.set(m.body, head.length);
  return hex(await crypto.subtle.digest("SHA-256", all));
};
