/**
 * Picks the layout of a roll-up tile from what fits its box. Pure: sizes are sums of fixed screen-px rows, so the
 * sizes computed here are the sizes the browser draws (a 14 px body font, 12 px secondary text, a 15 px headline %).
 */

export interface Box {
  w: number;
  h: number;
}

/** Richest first (design section 3). */
export type AreaLayout = 'full-links' | 'full' | 'line' | 'short' | 'bars' | 'total' | 'bar';
/** Richest first (design section 4). */
export type BoardLayout = 'full' | 'no-chart' | 'no-internal' | 'no-external' | 'goals' | 'summary' | 'compact' | 'bar';
export type StoryLayout = 'story-full' | 'story-line' | 'story-title';

export const AREA_LAYOUTS: readonly AreaLayout[] = ['full-links', 'full', 'line', 'short', 'bars', 'total', 'bar'];
export const BOARD_LAYOUTS: readonly BoardLayout[] = [
  'full',
  'no-chart',
  'no-internal',
  'no-external',
  'goals',
  'summary',
  'compact',
  'bar',
];
export const STORY_LAYOUTS: readonly StoryLayout[] = ['story-full', 'story-line', 'story-title'];

export interface AreaFitContent {
  /** Main boards of the area. */
  boards: number;
  storyMaps: number;
  /** Rows of the Internal and External sections together (non-zero types only). */
  linkRows: number;
  /** One board: its row shows only the name and the bar. */
  solo: boolean;
}

export interface BoardFitContent {
  loaded: boolean;
  story: boolean;
  topGoals: number;
  statuses: number;
  externalRows: number;
  internalRows: number;
}

/** Screen px. */
export const ROW_PX = {
  /** Padding inside the border, each side. */
  pad: 7,
  /** Between sections and between board blocks. */
  gap: 4,
  /** Between the rows of one block. */
  innerGap: 2,
  /** Title row (15 px headline %, pills). */
  head: 22,
  /** Summary line under a board's head. */
  summary: 18,
  /** One text line of 14 px. */
  line: 20,
  /** A status bar. */
  bar: 8,
  goal: 20,
  status: 18,
  sectionHead: 18,
  /** The "+ n more" row. */
  more: 18,
  chart: 96,
} as const;

/** Font size and unitless line height each text row assumes; renderers set exactly these with the row's height. */
export const ROW_TEXT = {
  head: { fontPx: 15, lineHeight: 1.25 },
  summary: { fontPx: 12, lineHeight: 1.3 },
  line: { fontPx: 14, lineHeight: 1.3 },
  goal: { fontPx: 14, lineHeight: 1.3 },
  status: { fontPx: 12, lineHeight: 1.3 },
  sectionHead: { fontPx: 12, lineHeight: 1.3 },
  more: { fontPx: 12, lineHeight: 1.3 },
} as const;

const R = ROW_PX;

/**
 * Minimum width per layout, chosen by hand so a truncated name and the layout's badges can share a line. `line` is
 * measured for its worst case (fit.test.ts): a header of "100% done" and a three-digit pill, a row of a name, "123
 * blocked" and "100%"; its rows leave Not live to the header's count. `full` and `full-links` share that header, so
 * they never go below `line`'s width.
 */
export const MIN_W: Record<AreaLayout | BoardLayout | StoryLayout | 'not-loaded', number> = {
  'full-links': 200,
  full: 200,
  line: 200,
  short: 130,
  bars: 90,
  total: 80,
  bar: 36,
  'no-chart': 180,
  'no-internal': 180,
  'no-external': 180,
  goals: 160,
  summary: 140,
  compact: 100,
  'story-full': 150,
  'story-line': 120,
  'story-title': 80,
  'not-loaded': 100,
};

const stack = (parts: number[], gap: number) => parts.reduce((s, p) => s + p, 0) + gap * Math.max(0, parts.length - 1);
const framed = (parts: number[]) => 2 * R.pad + stack(parts, R.gap);

const showsStoryMaps = (l: AreaLayout) => l === 'full-links' || l === 'full';
const isCut = (l: AreaLayout) => l === 'full' || l === 'line';

/** Items the layout lists: boards, and for the two richest layouts the story maps after them. */
function areaItems(layout: AreaLayout, c: AreaFitContent) {
  return c.boards + (showsStoryMaps(layout) ? c.storyMaps : 0);
}

/** Row counts the layout may show, largest first (`full` and `line` cut to at least three; the rest show all). */
export function areaRowChoices(layout: AreaLayout, c: AreaFitContent): number[] {
  if (layout === 'total' || layout === 'bar') return [0];
  const n = areaItems(layout, c);
  const lowest = isCut(layout) ? Math.min(3, n) : n;
  return Array.from({ length: n - lowest + 1 }, (_, i) => n - i);
}

/** Height of one board block; item `i` past the boards is a story map. */
function areaBlock(layout: AreaLayout, c: AreaFitContent, i: number) {
  const rows =
    layout === 'bars'
      ? [R.bar]
      : layout === 'line' || layout === 'short' || c.solo
        ? [R.line, R.bar]
        : [R.line, R.line, R.bar];
  if (i >= c.boards && showsStoryMaps(layout)) return stack([R.line, R.line, R.bar], R.innerGap);
  return stack(rows, R.innerGap);
}

export function areaLayoutSize(layout: AreaLayout, c: AreaFitContent, rows: number): Box {
  const w = MIN_W[layout];
  if (layout === 'bar') return { w, h: framed([R.bar]) };
  if (layout === 'total') return { w, h: framed([R.head, R.bar]) };
  const parts: number[] = [R.head];
  for (let i = 0; i < rows; i++) parts.push(areaBlock(layout, c, i));
  if (rows < areaItems(layout, c)) parts.push(R.more);
  if (layout === 'full-links' && c.linkRows > 0) parts.push(R.sectionHead + c.linkRows * R.status);
  return { w, h: framed(parts) };
}

const fits = (s: Box, box: Box) => s.w <= box.w && s.h <= box.h;

export function pickAreaLayout(c: AreaFitContent, box: Box): { layout: AreaLayout; rows: number } {
  for (const layout of AREA_LAYOUTS) {
    if (layout === 'full-links' && c.linkRows === 0) continue;
    for (const rows of areaRowChoices(layout, c))
      if (fits(areaLayoutSize(layout, c, rows), box)) return { layout, rows };
  }
  return { layout: 'bar', rows: 0 };
}

export function boardLayoutSize(layout: BoardLayout | StoryLayout | 'not-loaded', c: BoardFitContent): Box {
  const w = MIN_W[layout];
  const section = (rows: number, row: number = R.status) => (rows > 0 ? [R.sectionHead + rows * row] : []);
  const top = [R.head, R.summary, R.bar];
  const goals = section(c.topGoals, R.goal);
  const statuses = section(c.statuses);
  const external = section(c.externalRows);
  const internal = section(c.internalRows);
  switch (layout) {
    case 'full':
      return { w, h: framed([...top, ...goals, ...statuses, ...external, ...internal, R.chart]) };
    case 'no-chart':
      return { w, h: framed([...top, ...goals, ...statuses, ...external, ...internal]) };
    case 'no-internal':
      return { w, h: framed([...top, ...goals, ...statuses, ...external]) };
    case 'no-external':
      return { w, h: framed([...top, ...goals, ...statuses]) };
    case 'goals':
      return { w, h: framed([...top, ...goals]) };
    case 'summary':
      return { w, h: framed(top) };
    case 'compact':
      return { w, h: framed([R.line, R.bar]) };
    case 'bar':
      return { w, h: framed([R.bar]) };
    case 'story-full':
      return { w, h: framed([R.head, R.line, R.line]) };
    case 'story-line':
      return { w, h: framed([R.head, R.line]) };
    case 'story-title':
      return { w, h: framed([R.head]) };
    case 'not-loaded':
      return { w, h: framed([R.head, R.line]) };
  }
}

/**
 * The padding and bar height of the bar layout, the last layout of both kinds, which must fit any box: as measured
 * (`ROW_PX.pad` round a `ROW_PX.bar` bar) when the box holds it; in a smaller box the padding gives way first, then the
 * bar's height, so a tile too small for anything else still draws nothing past its border.
 */
export function barFit(box: Box): { pad: number; bar: number } {
  const bar = Math.max(0, Math.min(R.bar, box.h));
  return { pad: Math.max(0, Math.min(R.pad, (box.h - bar) / 2, box.w / 4)), bar };
}

export function pickBoardLayout(c: BoardFitContent, box: Box): BoardLayout | StoryLayout | 'not-loaded' {
  const order: readonly (BoardLayout | StoryLayout | 'not-loaded')[] = !c.loaded
    ? ['not-loaded']
    : c.story
      ? STORY_LAYOUTS
      : BOARD_LAYOUTS;
  return order.find((l) => fits(boardLayoutSize(l, c), box)) ?? 'bar';
}

/**
 * The smallest layout a board tile must hold: its title and status counts (`no-external`, the leanest layout with
 * Statuses), a story map's `story-full`, or `not-loaded` while the board isn't held.
 */
export function boardMinLayout(c: BoardFitContent): BoardLayout | StoryLayout | 'not-loaded' {
  return !c.loaded ? 'not-loaded' : c.story ? 'story-full' : 'no-external';
}
