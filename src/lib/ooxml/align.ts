/**
 * Matches the blocks of an edited document with the blocks it was made from.
 *
 * Blocks with the same print are the same block (a longest common subsequence,
 * so moved text never drags formatting along). What is left between two such
 * anchors was edited, added or removed: an edited block is paired with the
 * original it resembles most, in order; the rest is new.
 */
export interface AlignItem {
  /** Everything the block shows; equal prints mean an untouched block. */
  print: string;
  text: string;
  kind: string;
}

export interface AlignMatch {
  source: number;
  same: boolean;
}

/** Above this many cells the comparison table would be too slow and too big. */
const MAX_TABLE = 16_000_000;

function commonSubsequence(source: AlignItem[], target: AlignItem[]): [number, number][] {
  const pairs: [number, number][] = [];
  let start = 0;
  while (start < source.length && start < target.length && source[start].print === target[start].print) {
    pairs.push([start, start]);
    start += 1;
  }
  let sourceEnd = source.length;
  let targetEnd = target.length;
  const tail: [number, number][] = [];
  while (
    sourceEnd > start &&
    targetEnd > start &&
    source[sourceEnd - 1].print === target[targetEnd - 1].print
  ) {
    sourceEnd -= 1;
    targetEnd -= 1;
    tail.push([sourceEnd, targetEnd]);
  }
  const n = sourceEnd - start;
  const m = targetEnd - start;
  if (n > 0 && m > 0) {
    if ((n + 1) * (m + 1) <= MAX_TABLE) {
      const width = m + 1;
      const table = new Uint32Array((n + 1) * width);
      for (let i = n - 1; i >= 0; i -= 1) {
        for (let j = m - 1; j >= 0; j -= 1) {
          table[i * width + j] =
            source[start + i].print === target[start + j].print
              ? table[(i + 1) * width + j + 1] + 1
              : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
        }
      }
      let i = 0;
      let j = 0;
      while (i < n && j < m) {
        if (source[start + i].print === target[start + j].print) {
          pairs.push([start + i, start + j]);
          i += 1;
          j += 1;
        } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) i += 1;
        else j += 1;
      }
    } else {
      // Far too big to compare fully: take each block's next occurrence.
      const places = new Map<string, number[]>();
      for (let i = start; i < sourceEnd; i += 1) {
        const list = places.get(source[i].print);
        if (list) list.push(i);
        else places.set(source[i].print, [i]);
      }
      let from = start;
      for (let j = start; j < targetEnd; j += 1) {
        const next = places.get(target[j].print)?.find((i) => i >= from && i - from < 200);
        if (next === undefined) continue;
        pairs.push([next, j]);
        from = next + 1;
      }
    }
  }
  return [...pairs, ...tail.reverse()];
}

/** How much two texts share (0 to 1): words in common, or a common start and end. */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const limit = Math.min(a.length, b.length);
  let prefix = 0;
  while (prefix < limit && a[prefix] === b[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < limit - prefix && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]) suffix += 1;
  const ends = (prefix + suffix) / Math.max(a.length, b.length);
  const words = (text: string) => new Set(text.toLowerCase().split(/\s+/).filter(Boolean));
  const left = words(a);
  const right = words(b);
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return Math.max(ends, shared / Math.max(left.size, right.size, 1));
}

const RESEMBLES = 0.4;

export function alignBlocks(source: AlignItem[], target: AlignItem[]): (AlignMatch | undefined)[] {
  const result: (AlignMatch | undefined)[] = new Array(target.length).fill(undefined);
  const anchors = commonSubsequence(source, target);
  let fromSource = 0;
  let fromTarget = 0;
  for (const [sourceIndex, targetIndex] of [...anchors, [source.length, target.length] as [number, number]]) {
    // Blocks written as they are (kind "raw") have no original to look for.
    const open: number[] = [];
    for (let t = fromTarget; t < targetIndex; t += 1) if (target[t].kind !== "raw") open.push(t);
    const inPlace =
      open.length === sourceIndex - fromSource &&
      open.every((t, k) => source[fromSource + k].kind === target[t].kind);
    if (inPlace) {
      // As many as before, of the same kinds: edited in place.
      open.forEach((t, k) => {
        result[t] = { source: fromSource + k, same: false };
      });
    } else {
      let next = fromSource;
      for (const t of open) {
        let best = -1;
        let bestScore = RESEMBLES;
        for (let s = next; s < Math.min(sourceIndex, next + 100); s += 1) {
          if (source[s].kind !== target[t].kind) continue;
          const score = similarity(source[s].text, target[t].text);
          if (score > bestScore) {
            best = s;
            bestScore = score;
          }
        }
        if (best === -1) continue;
        result[t] = { source: best, same: false };
        next = best + 1;
      }
    }
    if (targetIndex < target.length) result[targetIndex] = { source: sourceIndex, same: true };
    fromSource = sourceIndex + 1;
    fromTarget = targetIndex + 1;
  }
  return result;
}
