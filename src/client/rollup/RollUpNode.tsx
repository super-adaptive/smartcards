import type { Node, NodeProps } from '@xyflow/react';
import { createContext, type MouseEvent, memo, type ReactNode, useContext, useRef } from 'react';
import type { Figures, RollUpRow, ShareRow } from '../../shared/rollup';
import { AREA_MINIMAP_COLORS } from '../canvas/areaNodes';
import { type AreaLayout, barFit, pickAreaLayout, ROW_PX } from './fit';
import { AREA_TITLE } from './geometry';
import { BORDER_PX, useFitBox } from './panel';
import { Bar, BarLine, Dot, Line, Name, NotLiveBadge, pctText, rowStyle, statusParts, TRUNCATE } from './rows';
import type { JumpRow } from './tiles';
import type { RollUpTile } from './useRollUps';
import './RollUp.css';

export type RollUpFlowNode = Node<{ tile: RollUpTile }, 'rollup'>;

/** What a click on a header, a row, a goal or "+ n more" does: the canvas jumps to the source. Nothing without a canvas. */
export const RollUpJumpContext = createContext<(row: JumpRow) => void>(() => {});

/**
 * The click handler of a source: it jumps, unless ⌥, ⌃, ⇧ or ⌘ is held, which does nothing on a tile (meeting gestures
 * never act on a roll-up). Enter and Space reach it as a click.
 */
export function useJumpOnClick(): (row: JumpRow) => (e: MouseEvent) => void {
  const jump = useContext(RollUpJumpContext);
  return (row) => (e) => {
    if (e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return;
    jump(row);
  };
}

export { BORDER_PX };

const R = ROW_PX;

const figureAttrs = (f: Figures) => ({
  'data-cards': f.cards,
  'data-open': f.open,
  'data-attention': f.attention,
  'data-done': f.done,
  'data-dropped': f.dropped,
  'data-blocked': f.blocked,
  'data-goals-open': f.goalsOpen,
  'data-goals-achieved': f.goalsAchieved,
});

const blockedOf = (r: RollUpRow) => (r.kind === 'board' ? r.figures.blocked : 0);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** Everything a tile's rows need: the stepped zoom turns screen px into flow units. */
interface Ctx {
  zoom: number;
  notLive: ReadonlySet<string>;
  onClick: (row: JumpRow) => (e: MouseEvent) => void;
}

/** The area's red blocked count in its header: "N blocked" in the richer layouts, the number alone in short. */
function Pill({ zoom, n, words }: { zoom: number; n: number; words: boolean }) {
  return (
    <span
      className="rollup-pill"
      title={`${n} blocked`}
      style={{ fontSize: 12 / zoom, lineHeight: 1.3, padding: `${1 / zoom}px ${7 / zoom}px`, borderRadius: 999 }}
    >
      {words ? `${n} blocked` : n}
    </span>
  );
}

function NotLive({ ctx, boardId }: { ctx: Ctx; boardId: string }) {
  if (!ctx.notLive.has(boardId)) return null;
  return <NotLiveBadge zoom={ctx.zoom} testId={`rollup-not-live-${boardId}`} />;
}

/** The area total: the first row of every layout but the bar. */
function Header({ layout, tile, ctx }: { layout: AreaLayout; tile: RollUpTile; ctx: Ctx }) {
  const { zoom } = ctx;
  const f = tile.rollUp.totals;
  const rich = layout === 'full-links' || layout === 'full' || layout === 'line';
  const words = rich || layout === 'short';
  // % done comes before any liveness note: the not-live count gives way first, never the share.
  const pct = (
    <span style={{ ...TRUNCATE, flex: '0 0 auto' }}>
      <b>{pctText(f)}</b>
      {words && ' done'}
    </span>
  );
  return (
    <Line zoom={zoom} kind="head">
      {pct}
      <span style={{ flex: '1 1 0' }} />
      {rich && tile.notLive > 0 && (
        <span
          className="rollup-not-live"
          style={{ ...TRUNCATE, flex: '0 1 auto', fontSize: 12 / zoom, padding: `0 ${5 / zoom}px` }}
        >
          {plural(tile.notLive, 'board')} not live
        </span>
      )}
      {f.blocked > 0 && (words ? <Pill zoom={zoom} n={f.blocked} words={rich} /> : <Dot zoom={zoom} n={f.blocked} />)}
    </Line>
  );
}

/** One board, story map or board not held, as `layout` draws it. */
function Block({ row, layout, solo, ctx }: { row: RollUpRow; layout: AreaLayout; solo: boolean; ctx: Ctx }) {
  const { zoom } = ctx;
  const full = layout === 'full-links' || layout === 'full';
  let body: ReactNode;
  let attrs: Record<string, string | number> = {};
  if (row.kind === 'storyMap') {
    attrs = { 'data-stories': row.stories, 'data-released': row.released };
    body = (
      <>
        <Line zoom={zoom}>
          <Name title={row.title} />
          <NotLive ctx={ctx} boardId={row.boardId} />
        </Line>
        <Line zoom={zoom}>
          <span className="rollup-muted" style={TRUNCATE}>
            {row.released} of {row.stories} stories released
          </span>
        </Line>
        <div className="rollup-barline" style={{ height: R.bar / zoom }}>
          <Bar zoom={zoom} parts={[['done', row.released]]} total={row.stories} />
        </div>
      </>
    );
  } else if (row.kind === 'missing') {
    attrs = { 'data-missing': 'true' };
    const notLoaded = (
      <span className="rollup-muted" style={{ ...TRUNCATE, flex: '0 1 auto' }}>
        Not loaded
      </span>
    );
    body = (
      <>
        <Line zoom={zoom}>
          <Name title={row.title} />
          {!(full && !solo) && notLoaded}
        </Line>
        {full && !solo && <Line zoom={zoom}>{notLoaded}</Line>}
        <BarLine zoom={zoom} f={null} blocked={false} />
      </>
    );
  } else {
    const f = row.figures;
    attrs = figureAttrs(f);
    const blocked = f.blocked > 0;
    if (layout === 'bars') body = <BarLine zoom={zoom} f={f} blocked={blocked} />;
    else {
      const head =
        layout === 'short' ? (
          <Line zoom={zoom}>
            <Name title={row.title} />
            {blocked && !solo && <Dot zoom={zoom} n={f.blocked} />}
          </Line>
        ) : (
          <Line zoom={zoom}>
            <Name title={row.title} />
            {/* The one-line row has no room for the mark beside its figures: the header's count says it. */}
            {layout !== 'line' && <NotLive ctx={ctx} boardId={row.boardId} />}
            {layout === 'line' && !solo && (
              <>
                {blocked && (
                  <span className="rollup-blocked" style={{ flex: 'none' }}>
                    {f.blocked} blocked
                  </span>
                )}
                <span className="rollup-muted" style={{ flex: 'none' }}>
                  {pctText(f)}
                </span>
              </>
            )}
          </Line>
        );
      body = (
        <>
          {head}
          {full && !solo && (
            <Line zoom={zoom}>
              <span style={TRUNCATE}>
                {blocked && <span className="rollup-blocked">{f.blocked} blocked · </span>}
                <span className="rollup-muted">{pctText(f)} done</span>
              </span>
            </Line>
          )}
          <div className="rollup-barline" style={{ height: R.bar / zoom }}>
            <Bar zoom={zoom} parts={statusParts(f)} total={f.cards} />
          </div>
        </>
      );
    }
  }
  return (
    <button
      type="button"
      className="rollup-block"
      data-testid={`rollup-row-board-${row.boardId}`}
      title={row.title}
      style={{ gap: R.innerGap / zoom, borderRadius: 4 / zoom }}
      onClick={ctx.onClick(row)}
      {...attrs}
    >
      {body}
    </button>
  );
}

/** The area's Internal and External rows, non-zero types only: plain text, one row per type. */
function Links({ tile, zoom }: { tile: RollUpTile; zoom: number }) {
  const figures = tile.rollUp.figures;
  if (!figures) return null;
  const groups: [string, string, readonly ShareRow[]][] = [
    ['internal', 'Internal', figures.internal.types],
    ['out', 'Out', figures.external.out],
    ['in', 'In', figures.external.in],
  ];
  return (
    <div className="rollup-links">
      <Line zoom={zoom} kind="sectionHead">
        <span className="rollup-muted" style={{ ...TRUNCATE, fontWeight: 600 }}>
          Links
        </span>
      </Line>
      {groups.flatMap(([key, label, rows]) =>
        rows.map((r) => (
          <div
            key={`${key}-${r.id}`}
            className="rollup-line"
            data-testid={`rollup-${key}-${tile.areaId}-${r.id}`}
            data-count={r.count}
            data-pct={r.pct}
            style={{ ...rowStyle('status', zoom), gap: 6 / zoom }}
          >
            <span className="rollup-swatch" style={{ width: 8 / zoom, height: 8 / zoom, background: r.color }} />
            <span className="rollup-muted" style={{ flex: 'none' }}>
              {label}
            </span>
            <span style={{ ...TRUNCATE, flex: '1 1 auto' }}>{r.name}</span>
            <span style={{ flex: 'none' }}>{r.count}</span>
          </div>
        )),
      )}
    </div>
  );
}

/**
 * An area's roll-up, fitted to its box: the richest layout of `pickAreaLayout` that fits, each row exactly as tall as it
 * measured. The area total leads; boards follow most blocked first, then by title; story maps come last. Read-only for
 * everyone; only the header and the rows are buttons, and the node carries no `nopan`, `nodrag` or `nowheel` class, so
 * dragging, scrolling and zooming over it move the canvas. The tile's border is the area's colour, its title above it.
 */
export const RollUpNode = memo(function RollUpNode({ data }: NodeProps<RollUpFlowNode>) {
  const { tile } = data;
  const onClick = useJumpOnClick();
  const panel = useRef<HTMLDivElement>(null);
  const { zoom, box } = useFitBox(tile.rect, panel);
  const { rollUp } = tile;
  const ctx: Ctx = { zoom, notLive: new Set(tile.notLiveIds), onClick };

  // `rollUp` lists rows by title, and the sort is stable, so equal counts stay in title order.
  const main = rollUp.rows.filter((r) => r.kind !== 'storyMap').sort((a, b) => blockedOf(b) - blockedOf(a));
  const stories = rollUp.rows.filter((r) => r.kind === 'storyMap');
  const figures = rollUp.figures;
  const linkRows = figures
    ? figures.internal.types.length + figures.external.out.length + figures.external.in.length
    : 0;
  const solo = main.length === 1;
  const { layout, rows } = pickAreaLayout({ boards: main.length, storyMaps: stories.length, linkRows, solo }, box);
  const items = layout === 'full-links' || layout === 'full' ? [...main, ...stories] : main;
  // Below the line layout a board not held has no row.
  const lean = layout === 'short' || layout === 'bars';
  const shown = items.slice(0, rows).filter((r) => !(lean && r.kind === 'missing'));
  const more = layout === 'full' || layout === 'line' ? items.length - rows : 0;
  const total = { kind: 'tile', areaId: tile.areaId } as const;
  const color = tile.color ? AREA_MINIMAP_COLORS[tile.color] : undefined;
  // The bar layout fits any box: in one smaller than it measured, its padding and then its bar give way.
  const { pad, bar } = layout === 'bar' ? barFit(box) : { pad: R.pad, bar: R.bar };

  const className = `rollup-tile rollup-area look-${tile.look}${tile.fading ? ` fading-${tile.fading}` : ''}`;
  return (
    <div
      className={className}
      data-testid={`rollup-tile-${tile.areaId}`}
      data-layout={layout}
      style={{ borderWidth: BORDER_PX / zoom, borderRadius: 10 / zoom, borderColor: color }}
    >
      <div
        className="rollup-area-title"
        data-testid={`rollup-area-title-${tile.areaId}`}
        title={rollUp.name}
        style={{
          ...TRUNCATE,
          fontSize: AREA_TITLE.fontPx / zoom,
          lineHeight: AREA_TITLE.lineHeight,
          marginBottom: AREA_TITLE.gapPx / zoom,
        }}
      >
        {rollUp.name}
      </div>
      <div
        ref={panel}
        className="rollup-fit"
        style={{ width: box.w / zoom, height: box.h / zoom, padding: pad / zoom, gap: R.gap / zoom }}
      >
        {layout === 'bar' || layout === 'total' ? (
          <button
            type="button"
            className="rollup-total"
            data-testid={`rollup-totals-${tile.areaId}`}
            // The bar layout holds only the bar: the area's name names the button.
            aria-label={layout === 'bar' ? rollUp.name : undefined}
            title={layout === 'bar' ? rollUp.name : undefined}
            style={{ gap: R.gap / zoom }}
            onClick={onClick(total)}
            {...figureAttrs(rollUp.totals)}
          >
            {layout === 'total' && <Header layout={layout} tile={tile} ctx={ctx} />}
            <BarLine
              zoom={zoom}
              f={rollUp.totals}
              blocked={layout === 'bar' && rollUp.totals.blocked > 0}
              height={bar}
            />
          </button>
        ) : (
          <>
            <button
              type="button"
              className="rollup-total"
              data-testid={`rollup-totals-${tile.areaId}`}
              style={rowStyle('head', zoom)}
              onClick={onClick(total)}
              {...figureAttrs(rollUp.totals)}
            >
              <Header layout={layout} tile={tile} ctx={ctx} />
            </button>
            {shown.map((row) => (
              <Block key={row.boardId} row={row} layout={layout} solo={solo} ctx={ctx} />
            ))}
            {more > 0 && (
              <button
                type="button"
                className="rollup-more"
                data-testid={`rollup-row-more-${tile.areaId}`}
                style={rowStyle('more', zoom)}
                onClick={onClick(total)}
              >
                + {more} more
              </button>
            )}
            {layout === 'full-links' && <Links tile={tile} zoom={zoom} />}
          </>
        )}
      </div>
    </div>
  );
});
