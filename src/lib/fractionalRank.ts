const DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const NON_ZERO_DIGITS =
  "123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function digitIndex(ch: string): number {
  const idx = DIGITS.indexOf(ch);
  return idx >= 0 ? idx : 0;
}

function normalizeRank(raw: string): string {
  const trimmed = raw.replace(/0+$/, "");
  return trimmed.length > 0 ? trimmed : "1";
}

/**
 * Generates clean sequential Fractional Indexing rank strings without trailing `'0'`
 * (`"a1"`, `"a2"`, ... `"az"`, `"b1"`...), matching `src-tauri/src/rank.rs`.
 */
export function generateRankAt(index: number): string {
  const base = NON_ZERO_DIGITS.length;
  const prefixIndex = Math.floor(index / base);
  const suffixIndex = index % base;

  if (prefixIndex < 26) {
    const prefixChar = String.fromCharCode(97 + prefixIndex);
    const suffixChar = NON_ZERO_DIGITS[suffixIndex] ?? "1";
    return `${prefixChar}${suffixChar}`;
  }

  const hi =
    NON_ZERO_DIGITS[Math.min(Math.floor(prefixIndex / base), base - 1)] ?? "z";
  const mid = NON_ZERO_DIGITS[prefixIndex % base] ?? "1";
  const lo = NON_ZERO_DIGITS[suffixIndex] ?? "1";
  return `z${hi}${mid}${lo}`;
}

function midpointBefore(b: string): string {
  let out = "";
  for (let i = 0; i < b.length; i += 1) {
    const idx = digitIndex(b[i] ?? "0");
    if (idx > 1) {
      out += DIGITS[Math.floor(idx / 2)] ?? "1";
      return out;
    }
    out += "0";
    if (idx === 1 && i === b.length - 1) {
      out += "V";
      return out;
    }
  }
  return `${out}V`;
}

function midpointAfter(a: string): string {
  if (a.length >= 2) {
    const lastChar = a[a.length - 1] ?? "1";
    const lastIdx = digitIndex(lastChar);
    if (lastIdx + 1 < DIGITS.length) {
      return `${a.slice(0, -1)}${DIGITS[lastIdx + 1]}`;
    }
  }
  if (a.length === 1) {
    return `${a}V`;
  }
  return `${a}V`;
}

function midpointBetweenStrings(a: string, b: string | null): string {
  let out = "";
  let i = 0;
  let upper: string | null = b;

  while (true) {
    const idxA = i < a.length ? digitIndex(a[i] ?? "0") : 0;
    const idxB =
      upper !== null && i < upper.length
        ? digitIndex(upper[i] ?? "z")
        : DIGITS.length;

    if (idxA === idxB) {
      out += DIGITS[idxA] ?? "0";
      i += 1;
      continue;
    }

    if (idxB - idxA >= 2) {
      const mid = Math.floor((idxA + idxB) / 2);
      out += DIGITS[mid] ?? "V";
      return out;
    }

    out += DIGITS[idxA] ?? "0";
    upper = null;
    i += 1;
  }
}

/**
 * Computes an O(1) Fractional Indexing rank string strictly between `prevRank` and `nextRank`
 * (`prevRank < result < nextRank` under ASCII / SQLite BINARY collation).
 */
export function generateRankBetween(
  prevRank?: string | null,
  nextRank?: string | null
): string {
  const a = prevRank && prevRank.length > 0 ? normalizeRank(prevRank) : null;
  const b = nextRank && nextRank.length > 0 ? normalizeRank(nextRank) : null;

  if (a === null && b === null) {
    return "a1";
  }
  if (a === null && b !== null) {
    return midpointBefore(b);
  }
  if (a !== null && b === null) {
    return midpointAfter(a);
  }
  if (a !== null && b !== null) {
    if (a >= b) {
      return midpointAfter(a);
    }
    return midpointBetweenStrings(a, b);
  }
  return "a1";
}

export function createBlockId(prefix = "blk"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random()
    .toString(36)
    .slice(2, 6)}`;
}
