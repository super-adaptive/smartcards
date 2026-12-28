import type * as Y from 'yjs';
import { MAX_DESCRIPTION } from './live';

/** Base tokens `[start, end)` became `text`. */
interface Hunk {
  start: number;
  end: number;
  text: string;
}

/** Part of the base that changed: hunks of both sides make it a conflict. */
interface Region {
  start: number;
  end: number;
  ours: Hunk[];
  theirs: Hunk[];
}

/**
 * The limits of one diff, as a merge runs on the server's one thread. Its memory grows with the square of the changed
 * tokens; the budget of token comparisons bounds its time, whatever the text repeats. Past either, the diff gives up
 * and the caller coarsens: words, then lines, then one change.
 */
const MAX_CHANGED_TOKENS = 2000;
const COMPARISON_BUDGET = 5_000_000;
/** Above this, tokenizing isn't worth it: each side counts as one change, found in linear time. */
const MAX_WORD_MERGE_LENGTH = 4 * MAX_DESCRIPTION;

/** Words, whitespace runs and single other characters. The `u` flag keeps surrogate pairs whole. */
const TOKEN = /[\p{L}\p{N}\p{M}_]+|\s+|[\s\S]/gu;
const tokensOf = (s: string): string[] => s.match(TOKEN) ?? [];
const WHITESPACE = /^\s*$/;

const isHighSurrogate = (unit: number) => unit >= 0xd800 && unit <= 0xdbff;
const isLowSurrogate = (unit: number) => unit >= 0xdc00 && unit <= 0xdfff;

/** The one range covering every difference, never splitting a surrogate pair: half an emoji would not survive Yjs. */
function changeBetween(base: string, next: string): Hunk {
  const shorter = Math.min(base.length, next.length);
  let start = 0;
  while (start < shorter && base.charCodeAt(start) === next.charCodeAt(start)) start++;
  if (start > 0 && isHighSurrogate(base.charCodeAt(start - 1))) start--;
  let tail = 0;
  while (
    tail < shorter - start &&
    base.charCodeAt(base.length - 1 - tail) === next.charCodeAt(next.length - 1 - tail)
  ) {
    tail++;
  }
  if (tail > 0 && isLowSurrogate(base.charCodeAt(base.length - tail))) tail--;
  return { start, end: base.length - tail, text: next.slice(start, next.length - tail) };
}

/** Myers' diff: for each token of `a`, the index in `b` it matches, or -1. Null past the limits above. */
function matchTokens(a: string[], b: string[]): Int32Array | null {
  const n = a.length;
  const m = b.length;
  const limit = Math.min(n + m, MAX_CHANGED_TOKENS);
  const offset = limit + 1;
  const furthest = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  let budget = COMPARISON_BUDGET;
  const pick = (v: Int32Array, center: number, d: number, k: number) =>
    k === -d || (k !== d && (v[center + k - 1] ?? 0) < (v[center + k + 1] ?? 0));

  for (let d = 0; d <= limit; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = pick(furthest, offset, d, k) ? (furthest[offset + k + 1] ?? 0) : (furthest[offset + k - 1] ?? 0) + 1;
      let y = x - k;
      const startedAt = x;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      budget -= x - startedAt + 1;
      if (budget < 0) return null;
      furthest[offset + k] = x;
      if (x !== n || y !== m) continue;

      // Found: walk back over the rounds, recording the runs of matches.
      const matches = new Int32Array(n).fill(-1);
      let atX = n;
      let atY = m;
      for (let round = d; round > 0; round--) {
        const before = trace[round - 1] as Int32Array;
        const center = round; // each saved round spans k from -round to round
        const atK = atX - atY;
        const fromInsert = pick(before, center, round, atK);
        const fromK = fromInsert ? atK + 1 : atK - 1;
        const fromX = before[center + fromK] ?? 0;
        const fromY = fromX - fromK;
        const startX = fromInsert ? fromX : fromX + 1;
        const startY = fromInsert ? fromY + 1 : fromY;
        while (atX > startX && atY > startY) matches[--atX] = --atY;
        atX = fromX;
        atY = fromY;
      }
      while (atX > 0 && atY > 0) matches[--atX] = --atY;
      return matches;
    }
    trace.push(furthest.slice(offset - d - 1, offset + d + 2));
  }
  return null;
}

/** The hunks turning `a` into `b`, by positions in `a`. Null past the diff's limits. Adjacent changes are one hunk. */
function align(a: string[], b: string[]): Hunk[] | null {
  const matches = matchTokens(a, b);
  if (!matches) return null;
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && matches[i] === j) {
      i++;
      j++;
      continue;
    }
    const start = i;
    while (i < a.length && matches[i] === -1) i++;
    const nextJ = i < a.length ? (matches[i] as number) : b.length;
    hunks.push({ start, end: i, text: b.slice(j, nextJ).join('') });
    j = nextJ;
  }
  return hunks;
}

/** Tokens gathered into lines: their text, and where each starts, with the end last. A line ends after a newline. */
function linesOf(tokens: string[]): { lines: string[]; starts: number[] } {
  const lines: string[] = [];
  const starts = [0];
  let line = '';
  tokens.forEach((token, i) => {
    line += token;
    if (token.includes('\n')) {
      lines.push(line);
      starts.push(i + 1);
      line = '';
    }
  });
  if (line) {
    lines.push(line);
    starts.push(tokens.length);
  }
  return { lines, starts };
}

/** How `base` became `next`, as separate hunks in order: by words, past the limits by lines, past those as one change. */
function hunksBetween(base: string[], next: string[]): Hunk[] {
  const shorter = Math.min(base.length, next.length);
  let head = 0;
  while (head < shorter && base[head] === next[head]) head++;
  let tail = 0;
  while (tail < shorter - head && base[base.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  const a = base.slice(head, base.length - tail);
  const b = next.slice(head, next.length - tail);
  if (a.length === 0 && b.length === 0) return [];
  const shifted = (h: Hunk) => ({ ...h, start: head + h.start, end: head + h.end });
  const one = [{ start: head, end: head + a.length, text: b.join('') }];
  if (a.length === 0 || b.length === 0) return one;

  const byWords = align(a, b);
  if (byWords) return byWords.map(shifted);
  const aLines = linesOf(a);
  const byLines = align(aLines.lines, linesOf(b).lines);
  if (!byLines) return one;
  return byLines.map((h) =>
    shifted({ start: aLines.starts[h.start] as number, end: aLines.starts[h.end] as number, text: h.text }),
  );
}

/**
 * An insertion next to text it repeats can sit in several places: ` b` after `a`, or `b ` after `a `. The same insertion
 * on both sides has to sit in one to be seen as the same, so each goes as far left as it can: not past the hunk before
 * it, and not into what the other side removed, which it would then bring back. Linear, within the same work budget as a
 * diff: past that, the rest stay where the diff put them.
 */
function leftmost(hunks: Hunk[], base: string[], other: Hunk[]): Hunk[] {
  const removed = other.filter((h) => h.start < h.end);
  let budget = COMPARISON_BUDGET;
  let floor = -1; // a hunk stays clear of the one before it: changes that touch count as one
  let r = 0;
  return hunks.map((hunk) => {
    let moved = hunk;
    if (hunk.start === hunk.end) {
      while (
        (removed[r]?.end ?? Number.POSITIVE_INFINITY) <= hunk.start &&
        removed[r + 1] &&
        (removed[r + 1] as Hunk).end <= hunk.start
      )
        r++;
      const last = removed[r];
      const inRemoved = last !== undefined && last.start < hunk.start && hunk.start < last.end;
      const stop = Math.max(floor + 1, last !== undefined && last.end <= hunk.start ? last.end : 0);
      const inserted = tokensOf(hunk.text);
      const n = inserted.length;
      let at = hunk.start;
      if (!inRemoved) {
        while (at > stop && budget-- > 0 && base[at - 1] === inserted[(n - 1 - ((hunk.start - at) % n) + n) % n]) at--;
      }
      const turns = (hunk.start - at) % n;
      moved =
        at === hunk.start
          ? hunk
          : { start: at, end: at, text: [...inserted.slice(n - turns), ...inserted.slice(0, n - turns)].join('') };
    }
    floor = moved.end;
    return moved;
  });
}

/** Whether a hunk changes what the region changes. An insertion at the edge of a replaced range is apart from it. */
function clashes(start: number, end: number, h: Hunk): boolean {
  if (start === end && h.start === h.end) return start === h.start;
  return h.start < end && start < h.end;
}

/** The changed parts in order, with hunks of both sides that touch the same part of the base gathered together. */
function regionsOf(oursHunks: Hunk[], theirsHunks: Hunk[]): Region[] {
  const regions: Region[] = [];
  let o = 0;
  let t = 0;
  while (o < oursHunks.length || t < theirsHunks.length) {
    const nextOurs = oursHunks[o];
    const nextTheirs = theirsHunks[t];
    // By where they start; at one place an insertion goes first, and theirs before ours.
    const theirsFirst =
      !nextOurs ||
      (nextTheirs !== undefined &&
        (nextTheirs.start < nextOurs.start ||
          (nextTheirs.start === nextOurs.start &&
            (nextTheirs.start === nextTheirs.end || nextOurs.start !== nextOurs.end))));
    const first = (theirsFirst ? nextTheirs : nextOurs) as Hunk;
    const region: Region = { start: first.start, end: first.end, ours: [], theirs: [] };
    (theirsFirst ? region.theirs : region.ours).push(first);
    if (theirsFirst) t++;
    else o++;
    // The region grows for as long as a hunk of either side clashes with it.
    for (;;) {
      const a = oursHunks[o];
      const b = theirsHunks[t];
      const next = a && clashes(region.start, region.end, a) ? a : b && clashes(region.start, region.end, b) ? b : null;
      if (!next) break;
      if (next === a) {
        region.ours.push(a);
        o++;
      } else {
        region.theirs.push(next);
        t++;
      }
      region.start = Math.min(region.start, next.start);
      region.end = Math.max(region.end, next.end);
    }
    regions.push(region);
  }
  return regions;
}

const isConflict = (r: Region) => r.ours.length > 0 && r.theirs.length > 0;

/**
 * Whitespace is the same in most sentences, so a rewrite on both sides would otherwise come out word by word.
 * Conflicts with only whitespace between them become one.
 */
function joinConflicts(regions: Region[], tokens: string[]): Region[] {
  const joined: Region[] = [];
  for (const region of regions) {
    const last = joined.at(-1);
    if (
      last &&
      isConflict(last) &&
      isConflict(region) &&
      WHITESPACE.test(tokens.slice(last.end, region.start).join(''))
    ) {
      last.end = region.end;
      last.ours.push(...region.ours);
      last.theirs.push(...region.theirs);
    } else {
      joined.push(region);
    }
  }
  return joined;
}

/** The base between `start` and `end` with one side's hunks applied. */
function sideOf(base: string[], start: number, end: number, hunks: Hunk[]): string {
  let out = '';
  let at = start;
  for (const h of hunks) {
    out += base.slice(at, h.start).join('') + h.text;
    at = h.end;
  }
  return out + base.slice(at, end).join('');
}

/** Every word and mark of `part`, whitespace aside, is in `whole`, in the same order. */
function wordsInOrder(part: string[], whole: string[]): boolean {
  let at = 0;
  for (const token of part) {
    if (WHITESPACE.test(token)) continue;
    while (at < whole.length && whole[at] !== token) at++;
    if (at === whole.length) return false;
    at++;
  }
  return true;
}

/** A text's words and marks, each with the whitespace before it, and the whitespace left at the end. */
function wordsOf(tokens: string[]): { words: string[]; before: string[]; after: string } {
  const words: string[] = [];
  const before: string[] = [];
  let gap = '';
  for (const token of tokens) {
    if (WHITESPACE.test(token)) {
      gap += token;
    } else {
      words.push(token);
      before.push(gap);
      gap = '';
    }
  }
  return { words, before, after: gap };
}

/**
 * Two versions with at least half of the shorter's words in common, in order: much the same text, each with more of its
 * own, as two people's copies are after a restart. Each shared word once, and between them theirs then ours. Null for
 * versions less alike than that, which are two rewrites and stay whole. Whitespace isn't what they share.
 */
function sharedOnce(tokensT: string[], tokensO: string[]): string | null {
  const t = wordsOf(tokensT);
  const o = wordsOf(tokensO);
  const matches = matchTokens(t.words, o.words);
  if (!matches) return null;
  const shared = matches.reduce((n, m) => (m === -1 ? n : n + 1), 0);
  if (shared * 2 < Math.min(t.words.length, o.words.length)) return null;
  let out = '';
  /** A side's piece, kept apart from the other side's by a space if they would touch. */
  const add = (piece: string) => {
    out = sideBySide(out, piece);
  };
  let j = 0;
  const oursUpTo = (end: number) => {
    for (; j < end; j++) add(`${o.before[j]}${o.words[j]}`);
  };
  t.words.forEach((word, i) => {
    const m = matches[i] as number;
    if (m !== -1) {
      oursUpTo(m);
      j = m + 1;
    }
    add(`${t.before[i]}${word}`);
  });
  oursUpTo(o.words.length);
  return out + t.after;
}

/** Two texts kept side by side, theirs then ours: one space if two characters would otherwise touch into one word. */
const sideBySide = (theirs: string, ours: string): string =>
  theirs && ours && !/\s$/.test(theirs) && !/^\s/.test(ours) ? `${theirs} ${ours}` : theirs + ours;

/**
 * Two versions of one part: what they share at either end once, cut on whole words only, and between it both, theirs
 * then ours. If the whole words of what's left of one are all in the other, in order, it is that other being typed
 * further: only the longer stays. Letters don't count: `t` isn't part of `the`, and `car` and `card` are two words.
 * Much the same text on both sides keeps what they share once (`sharedOnce`).
 */
function bothOf(theirs: string, ours: string): string {
  const t = tokensOf(theirs);
  const o = tokensOf(ours);
  const shorter = Math.min(t.length, o.length);
  let head = 0;
  while (head < shorter && t[head] === o[head]) head++;
  let tail = 0;
  while (tail < shorter - head && t[t.length - 1 - tail] === o[o.length - 1 - tail]) tail++;
  const tokensT = t.slice(head, t.length - tail);
  const tokensO = o.slice(head, o.length - tail);
  const midT = tokensT.join('');
  const midO = tokensO.join('');
  const middle = wordsInOrder(tokensT, tokensO)
    ? midO
    : wordsInOrder(tokensO, tokensT)
      ? midT
      : (sharedOnce(tokensT, tokensO) ?? sideBySide(midT, midO));
  return t.slice(0, head).join('') + middle + t.slice(t.length - tail).join('');
}

/** For text too large to tokenize: each side as the one range it changed, kept whole if the two overlap. Linear. */
function mergeRanges(base: string, ours: string, theirs: string): string {
  const o = changeBetween(base, ours);
  const t = changeBetween(base, theirs);
  if (t.start === t.end && o.start === o.end && t.start === o.start) {
    return base.slice(0, t.start) + sideBySide(t.text, o.text) + base.slice(t.end);
  }
  if (t.end <= o.start) {
    return base.slice(0, t.start) + t.text + base.slice(t.end, o.start) + o.text + base.slice(o.end);
  }
  if (o.end <= t.start) {
    return base.slice(0, o.start) + o.text + base.slice(o.end, t.start) + t.text + base.slice(t.end);
  }
  const start = Math.min(o.start, t.start);
  const end = Math.max(o.end, t.end);
  const side = (c: Hunk) => base.slice(start, c.start) + c.text + base.slice(c.end, end);
  return base.slice(0, start) + sideBySide(side(t), side(o)) + base.slice(end);
}

/**
 * Merges a write from outside a session (`theirs`) into the session's text (`ours`); both started from `base`.
 * A three-way merge over words: changes to different parts each apply on their own. Where both changed the same part,
 * both survive, their text then ours with a space if they would touch, without what the two versions share. Nothing typed is lost: a delete across
 * someone's change may bring text back, but never drops the change.
 */
export function mergeOutsideEdit(base: string, ours: string, theirs: string): string {
  if (theirs === base || ours === theirs) return ours;
  if (ours === base) return theirs;
  if (Math.max(base.length, ours.length, theirs.length) > MAX_WORD_MERGE_LENGTH) return mergeRanges(base, ours, theirs);

  const tokens = tokensOf(base);
  const oursHunks = hunksBetween(tokens, tokensOf(ours));
  const theirsHunks = hunksBetween(tokens, tokensOf(theirs));
  const regions = regionsOf(leftmost(oursHunks, tokens, theirsHunks), leftmost(theirsHunks, tokens, oursHunks));
  let out = '';
  let at = 0;
  for (const region of joinConflicts(regions, tokens)) {
    const { start, end } = region;
    out += tokens.slice(at, start).join('');
    out += isConflict(region)
      ? bothOf(sideOf(tokens, start, end, region.theirs), sideOf(tokens, start, end, region.ours))
      : (region.ours[0] ?? region.theirs[0])?.text;
    at = end;
  }
  return out + tokens.slice(at).join('');
}

/** A removed word goes with the space before it: a word typed right after it then keeps the space that follows. */
function removalsLeft(hunks: Hunk[], base: string[]): Hunk[] {
  let floor = -1;
  return hunks.map((hunk) => {
    let moved = hunk;
    if (hunk.text === '') {
      let { start, end } = hunk;
      while (start - 1 > floor && base[start - 1] === base[end - 1]) {
        start--;
        end--;
      }
      moved = { start, end, text: '' };
    }
    floor = moved.end;
    return moved;
  });
}

/** What turns `current` into `next`, each part on its own, by positions in `current`. */
function changesBetween(current: string, next: string): Hunk[] {
  if (Math.max(current.length, next.length) > MAX_WORD_MERGE_LENGTH) return [changeBetween(current, next)];
  const tokens = tokensOf(current);
  const offsets = [0];
  for (const token of tokens) offsets.push((offsets.at(-1) as number) + token.length);
  // Leftmost, so a word goes in with the space before it: someone removing the next word and its space leaves it whole.
  // A word goes whole, not by the letters it differs in, or typing elsewhere could land inside it.
  return removalsLeft(leftmost(hunksBetween(tokens, tokensOf(next)), tokens, []), tokens).map((hunk) => ({
    start: offsets[hunk.start] as number,
    end: offsets[hunk.end] as number,
    text: hunk.text,
  }));
}

/**
 * Turns `text` into `next` by replacing only what differs, part by part, so concurrent typing elsewhere stays put. One
 * range around two changes would delete and write back everything between them, and two clients doing that double it.
 */
export function applyTextChange(text: Y.Text, next: string, origin: unknown): void {
  const current = text.toString();
  if (current === next) return;
  const changes = changesBetween(current, next);
  text.doc?.transact(() => {
    for (const { start, end, text: inserted } of changes.reverse()) {
      if (end > start) text.delete(start, end - start);
      if (inserted) text.insert(start, inserted);
    }
  }, origin);
}
