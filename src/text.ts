/** The longest prefix that fits in the UTF-8 byte budget, dropping any partial code point. */
export const utf8Prefix = (value: string, maxBytes: number): string => {
  if (value.length * 3 <= maxBytes) return value;
  const { read } = new TextEncoder().encodeInto(value, new Uint8Array(maxBytes));
  return value.slice(0, read);
};
