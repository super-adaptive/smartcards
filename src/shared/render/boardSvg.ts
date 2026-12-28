// A board, or one lane of it, as SVG (#56): drawn from the board data and the shared layout geometry only, so the
// server can render what the browser shows at Far zoom without a browser.

import {
  boardLayout,
  CARD_H,
  CARD_W,
  COLUMN_HEAD_H,
  columnBands,
  type LayoutProblem,
  laneTops,
  layoutProblems,
} from '../layout';
import { PALETTE } from '../palette';
import type { Board, Id } from '../types';

export interface RenderOptions {
  /** Only this lane (with the column header row). */
  laneId?: Id;
  /** Outline the board's layout problems in red, with a legend. */
  problems?: boolean;
}

export interface RenderedSvg {
  svg: string;
  /** The drawing's size in board units (before any scale). */
  width: number;
  height: number;
}

const FONT = 'DejaVu Sans, sans-serif';
const PROBLEM = '#d64545';
const LEGEND_H = 28;

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

/** A title in at most `lines` lines of about `chars` characters, the last cut with an ellipsis. */
function wrap(text: string, chars: number, lines: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (next.length <= chars) {
      line = next;
      continue;
    }
    if (line) out.push(line);
    line = word.length > chars ? `${word.slice(0, chars - 1)}…` : word;
    if (out.length === lines) break;
  }
  if (line && out.length < lines) out.push(line);
  if (out.length === lines && words.join(' ').length > out.join(' ').length) {
    const last = out[lines - 1]!;
    out[lines - 1] = last.length >= chars ? `${last.slice(0, chars - 1)}…` : `${last}…`;
  }
  return out.slice(0, lines);
}

const dash = (line: string) =>
  line === 'dashed' ? ' stroke-dasharray="8 6"' : line === 'dotted' ? ' stroke-dasharray="2 5"' : '';

export function renderBoardSvg(board: Board, opts: RenderOptions = {}): RenderedSvg {
  const { headerWidth, contentWidth } = boardLayout(board);
  const lanes = opts.laneId ? board.lanes.filter((l) => l.id === opts.laneId) : board.lanes;
  const shown: Board = { ...board, lanes };
  const tops = laneTops(shown, new Set());
  const head = board.zones.length ? COLUMN_HEAD_H : 0;
  const lanesHeight = lanes.reduce((h, l) => h + l.height, 0);
  const problems: LayoutProblem[] = opts.problems ? layoutProblems(board) : [];
  const width = headerWidth + contentWidth;
  const height = head + lanesHeight + (opts.problems ? LEGEND_H : 0);
  const laneIds = new Set(lanes.map((l) => l.id));
  const cards = board.cards.filter((c) => laneIds.has(c.laneId));
  const at = (c: (typeof cards)[number]) => ({ x: headerWidth + c.x, y: head + (tops.get(c.laneId)?.top ?? 0) + c.y });
  const parts: string[] = [];
  parts.push(`<rect width="${width}" height="${height}" fill="${PALETTE.paper}"/>`);

  // Columns: tints down the lanes, and the header row above them.
  for (const z of columnBands(board)) {
    const x = headerWidth + z.x;
    const tint = z.color && z.color !== 'none' ? PALETTE.tints[z.color] : null;
    if (tint) parts.push(`<rect x="${x}" y="${head}" width="${z.width}" height="${lanesHeight}" fill="${tint}"/>`);
    parts.push(
      `<rect x="${x}" y="0" width="${z.width}" height="${head}" fill="${PALETTE.laneHeader}" stroke="${PALETTE.line}"/>`,
    );
    parts.push(`<text x="${x + 12}" y="${head / 2 + 5}" font-size="15" font-weight="bold">${esc(z.name)}</text>`);
  }

  // Lanes: alternating bands, the title and goals in the value column.
  lanes.forEach((l, i) => {
    const y = head + (tops.get(l.id)?.top ?? 0);
    parts.push(
      `<rect x="0" y="${y}" width="${width}" height="${l.height}" fill="${i % 2 ? PALETTE.laneOdd : PALETTE.laneEven}" stroke="${PALETTE.line}"/>`,
    );
    if (headerWidth > 0) {
      parts.push(`<rect x="0" y="${y}" width="${headerWidth}" height="${l.height}" fill="${PALETTE.laneHeader}"/>`);
    }
    parts.push(`<text x="12" y="${y + 24}" font-size="16" font-weight="bold">${esc(l.title)}</text>`);
    l.valueCards.forEach((v, k) => {
      if (headerWidth === 0 || 48 + k * 20 > l.height - 8) return;
      parts.push(`<text x="16" y="${y + 48 + k * 20}" font-size="12">• ${esc(wrap(v.title, 30, 1)[0] ?? '')}</text>`);
    });
  });

  // Relations: straight lines between card centres, as at Far.
  const byId = new Map(cards.map((c) => [c.id, c]));
  for (const r of board.relations) {
    const from = byId.get(r.from);
    const to = byId.get(r.to);
    const type = board.relationTypes.find((t) => t.id === r.typeId);
    if (!from || !to || !type) continue;
    const [a, b] = [at(from), at(to)];
    parts.push(
      `<line x1="${a.x + CARD_W / 2}" y1="${a.y + CARD_H / 2}" x2="${b.x + CARD_W / 2}" y2="${b.y + CARD_H / 2}" stroke="${esc(type.color)}" stroke-width="2"${dash(type.line)}/>`,
    );
  }

  // Cards: a rounded rect in the status colour with up to two lines of title.
  const flagged = new Set(problems.flatMap((p) => [p.cardId, p.otherCardId]).filter(Boolean));
  for (const c of cards) {
    const { x, y } = at(c);
    const status = board.statuses.find((s) => s.id === c.statusId);
    const fill = status?.color ?? '#ffffff';
    const outline = flagged.has(c.id) ? `stroke="${PROBLEM}" stroke-width="4"` : `stroke="${PALETTE.line}"`;
    parts.push(
      `<rect x="${x}" y="${y}" width="${CARD_W}" height="${CARD_H}" rx="8" fill="${esc(fill)}" fill-opacity="0.85" ${outline}/>`,
    );
    wrap(c.title, 24, 2).forEach((line, k) => {
      parts.push(`<text x="${x + 10}" y="${y + 26 + k * 18}" font-size="14">${esc(line)}</text>`);
    });
  }

  if (opts.problems) {
    const y = height - LEGEND_H;
    const text = problems.length
      ? `${problems.length} layout problem${problems.length === 1 ? '' : 's'}, outlined in red`
      : 'No layout problems';
    parts.push(`<rect x="0" y="${y}" width="${width}" height="${LEGEND_H}" fill="${PALETTE.paper}"/>`);
    parts.push(`<rect x="12" y="${y + 8}" width="14" height="12" fill="none" stroke="${PROBLEM}" stroke-width="3"/>`);
    parts.push(`<text x="34" y="${y + 19}" font-size="13">${esc(text)}</text>`);
  }

  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" ` +
    `font-family="${FONT}" fill="${PALETTE.ink}">${parts.join('')}</svg>`;
  return { svg, width, height };
}
