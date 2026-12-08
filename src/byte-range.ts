/**
 * The `Range` request header for attachment downloads (RFC 9110 §14.1–14.2).
 * Only the `bytes` unit and a single range are served. R2 itself reads the
 * whole object for a multi-range header (spike 0006), so the header is parsed
 * here and R2 gets an explicit offset and length.
 */

/** One `int-range` (`first-` or `first-last`) or `suffix-range` (`-length`). */
export type ByteRange =
  | { readonly first: number; readonly last: number | null }
  | { readonly suffix: number };

/**
 * - `full`: no `Range`, or one to ignore (another unit, or not valid syntax;
 *   RFC 9110 §14.2 lets a server ignore it): serve the whole representation.
 * - `multiple`: more than one valid range: refused with `416` (§15.5.17
 *   allows rejecting a range set).
 */
export type RangeRequest =
  | { readonly kind: "full" }
  | { readonly kind: "single"; readonly range: ByteRange }
  | { readonly kind: "multiple" };

const INT_RANGE = /^(\d+)-(\d*)$/;
const SUFFIX_RANGE = /^-(\d+)$/;

const parseSpec = (spec: string): ByteRange | null => {
  const int = INT_RANGE.exec(spec);
  if (int) {
    const first = Number(int[1]);
    const last = int[2] === "" ? null : Number(int[2]);
    return last !== null && last < first ? null : { first, last };
  }
  const suffix = SUFFIX_RANGE.exec(spec);
  return suffix ? { suffix: Number(suffix[1]) } : null;
};

export const parseRange = (header: string | undefined): RangeRequest => {
  if (header === undefined) return { kind: "full" };
  const set = /^bytes=(.*)$/i.exec(header.trim());
  if (!set) return { kind: "full" };
  const specs = set[1]!.split(",").map((spec) => spec.trim()).filter((spec) => spec !== "");
  const ranges = specs.map(parseSpec);
  if (ranges.length === 0 || ranges.some((range) => range === null)) return { kind: "full" };
  return ranges.length === 1 ? { kind: "single", range: ranges[0]! } : { kind: "multiple" };
};

/** The bytes a range selects from `size` bytes, or null when it is unsatisfiable (§14.1.1). */
export const resolveRange = (range: ByteRange, size: number): { readonly offset: number; readonly length: number } | null => {
  if ("suffix" in range) {
    if (range.suffix === 0 || size === 0) return null;
    const length = Math.min(range.suffix, size);
    return { offset: size - length, length };
  }
  if (range.first >= size) return null;
  const last = range.last === null ? size - 1 : Math.min(range.last, size - 1);
  return { offset: range.first, length: last - range.first + 1 };
};
