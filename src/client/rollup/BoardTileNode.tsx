import type { Node, NodeProps } from '@xyflow/react';
import { type MouseEvent, memo, type ReactNode, useRef } from 'react';
import type { BoardTileFigures } from '../../shared/rollup';
import { OwnerChipView } from '../canvas/BoardFrame';
import { type BoardFitContent, type BoardLayout, barFit, pickBoardLayout, ROW_PX } from './fit';
import { BORDER_PX, useFitBox } from './panel';
import { useJumpOnClick } from './RollUpNode';
import { Bar, BarLine, Dot, KEEP, Line, Name, NotLiveBadge, pctText, rowStyle, TRUNCATE } from './rows';
import { ExternalSection, externalRows, InternalSection, type RowsOwner, Section, ShareRows } from './ShareBars';
import type { BoardTile } from './useRollUps';
import './RollUp.css';

export type BoardTileFlowNode = Node<{ tile: BoardTile }, 'boardTile'>;

const R = ROW_PX;

/** What the tile measures its layouts with: the rows its sections would draw. */
function fitContent(figures: BoardTileFigures | null): BoardFitContent {
  return {
    loaded: figures !== null,
    story: figures?.storyMap != null,
    topGoals: figures?.topGoals.length ?? 0,
    statuses: figures?.statuses.length ?? 0,
    externalRows: figures ? externalRows(figures.external) : 0,
    internalRows: figures?.internal.types.length ?? 0,
  };
}

/** Which sections each board layout keeps, richest first (design section 4). */
const SECTIONS: Record<BoardLayout, { goals: boolean; statuses: boolean; external: boolean; internal: boolean }> = {
  full: { goals: true, statuses: true, external: true, internal: true },
  'no-chart': { goals: true, statuses: true, external: true, internal: true },
  'no-internal': { goals: true, statuses: true, external: true, internal: false },
  'no-external': { goals: true, statuses: true, external: false, internal: false },
  goals: { goals: true, statuses: false, external: false, internal: false },
  summary: { goals: false, statuses: false, external: false, internal: false },
  compact: { goals: false, statuses: false, external: false, internal: false },
  bar: { goals: false, statuses: false, external: false, internal: false },
};

/**
 * A board's tile: what its frame gives way to once a card is under 30 px wide. Read-only, drawn from the figures the
 * browser worked out, in the richest layout of `pickBoardLayout` that fits the box `useFitBox` gives (the tile inside its
 * border, or the pane when the tile is larger); every row is exactly as tall as it measured. Blockers come before
 * detail: the summary line ("P% done · N blocked · goals …") and the bar lead, then top goals, Statuses, External,
 * Internal and the chart slot. The head, the summary and the figure rows jump to the board (a story map's rows are
 * text), a goal to its lane. Like the area tile it never takes the pointer except on its buttons.
 */
export const BoardTileNode = memo(function BoardTileNode({ data }: NodeProps<BoardTileFlowNode>) {
  const { tile } = data;
  const { boardId, figures } = tile;
  const onClick = useJumpOnClick();
  const panel = useRef<HTMLDivElement>(null);
  const { zoom, box } = useFitBox(tile.rect, panel);
  const layout = pickBoardLayout(fitContent(figures), box);
  const head = { kind: 'boardTile', boardId } as const;
  const owner: RowsOwner = { boardId, zoom, jump: onClick, target: head };
  // The bar layout fits any box: in one smaller than it measured, its padding and then its bar give way.
  const { pad, bar } = layout === 'bar' ? barFit(box) : { pad: R.pad, bar: R.bar };

  const title = (
    <button
      type="button"
      className="rollup-head"
      data-testid={`board-tile-head-${boardId}`}
      title={tile.title}
      onClick={onClick(head)}
    >
      <Name title={tile.title} />
    </button>
  );
  /** Title, admin chip and Not live: the first row of every layout but compact and bar. */
  const headRow = (
    <div className="board-tile-head-row rollup-line" style={{ ...rowStyle('head', zoom), gap: 6 / zoom }}>
      {title}
      <OwnerChipView boardId={boardId} admins={tile.admins} testId="board-tile-admin" />
      {tile.notLive && <NotLiveBadge zoom={zoom} testId={`board-tile-not-live-${boardId}`} />}
    </div>
  );

  let body: ReactNode;
  if (layout === 'not-loaded')
    body = (
      <>
        {headRow}
        <Line zoom={zoom}>
          <span className="rollup-muted" style={TRUNCATE} data-testid={`board-tile-not-loaded-${boardId}`}>
            Not loaded
          </span>
        </Line>
      </>
    );
  else if (figures === null)
    // Not even "Not loaded" fits: an empty bar.
    body = (
      <BarButton
        onClick={onClick(head)}
        boardId={boardId}
        title={tile.title}
        zoom={zoom}
        height={bar}
        bar={<BarLine zoom={zoom} f={null} blocked={false} height={bar} />}
      />
    );
  else if (figures.storyMap) {
    const { stories, released } = figures.storyMap;
    body =
      layout === 'story-full' || layout === 'story-line' || layout === 'story-title' ? (
        <>
          {headRow}
          {layout === 'story-full' && (
            <>
              <StoryRow zoom={zoom} testId={`board-tile-stories-${boardId}`} name="Stories" count={stories} />
              <StoryRow zoom={zoom} testId={`board-tile-released-${boardId}`} name="Released" count={released} />
            </>
          )}
          {layout === 'story-line' && (
            <Line zoom={zoom}>
              <span
                className="rollup-muted"
                style={TRUNCATE}
                data-testid={`board-tile-released-${boardId}`}
                data-count={released}
                data-stories={stories}
              >
                {released}/{stories} released
              </span>
            </Line>
          )}
        </>
      ) : (
        <BarButton
          onClick={onClick(head)}
          boardId={boardId}
          title={tile.title}
          zoom={zoom}
          height={bar}
          bar={
            <div className="rollup-barline" style={{ height: bar / zoom }}>
              <Bar zoom={zoom} parts={[['done', released]]} total={stories} height={bar} />
            </div>
          }
        />
      );
  } else {
    const f = figures.figures;
    const blocked = f.blocked > 0;
    if (layout === 'bar')
      body = (
        <BarButton
          onClick={onClick(head)}
          boardId={boardId}
          title={tile.title}
          zoom={zoom}
          height={bar}
          bar={<BarLine zoom={zoom} f={f} blocked={blocked} height={bar} />}
        />
      );
    else if (layout === 'compact')
      body = (
        <>
          <div className="rollup-line" style={{ ...rowStyle('line', zoom), gap: 6 / zoom }}>
            {title}
            {blocked && <Dot zoom={zoom} n={f.blocked} />}
          </div>
          <BarLine zoom={zoom} f={f} blocked={false} />
        </>
      );
    else {
      const keep = SECTIONS[layout as BoardLayout];
      body = (
        <>
          {headRow}
          <button
            type="button"
            className="board-tile-summary rollup-line"
            data-testid={`board-tile-summary-${boardId}`}
            style={rowStyle('summary', zoom)}
            onClick={onClick(head)}
          >
            {/* The goals only take the room that is left (a basis of 0: a shrink factor, however small, would cut the % done
                too), then the % done gives way; the blocked count is never cut. */}
            <span style={{ ...TRUNCATE, flex: '0 1 auto' }}>
              <b>{pctText(f)}</b> done
            </span>
            <span
              className={blocked ? 'rollup-blocked' : undefined}
              data-testid={`board-tile-blocked-${boardId}`}
              data-count={f.blocked}
              style={{ ...KEEP, whiteSpace: 'pre' }}
            >
              {` · ${f.blocked} blocked`}
            </span>
            <span
              className="rollup-muted"
              data-testid={`board-tile-goals-${boardId}`}
              data-open={f.goalsOpen}
              data-achieved={f.goalsAchieved}
              style={{ ...TRUNCATE, flex: '1 1 0', whiteSpace: 'pre' }}
            >
              {` · goals ${f.goalsOpen} open, ${f.goalsAchieved} achieved`}
            </span>
          </button>
          <BarLine zoom={zoom} f={f} blocked={false} />
          {keep.goals && figures.topGoals.length > 0 && (
            <Section title="Top goals" zoom={zoom}>
              {figures.topGoals.map((g) => (
                <button
                  key={g.valueCardId}
                  type="button"
                  className="rollup-goal rollup-line"
                  data-testid={`board-tile-goal-${boardId}-${g.valueCardId}`}
                  title={g.title}
                  style={{ ...rowStyle('goal', zoom), paddingLeft: 6 / zoom, borderLeftWidth: 3 / zoom }}
                  onClick={onClick({ kind: 'goal', boardId, laneId: g.laneId })}
                >
                  <span style={TRUNCATE}>{g.title}</span>
                </button>
              ))}
            </Section>
          )}
          {keep.statuses && figures.statuses.length > 0 && (
            <Section title="Statuses" zoom={zoom}>
              <ShareRows
                rows={figures.statuses}
                testPrefix={`board-tile-status-${boardId}`}
                zoom={zoom}
                jump={onClick}
                target={head}
              />
            </Section>
          )}
          {keep.external && externalRows(figures.external) > 0 && (
            <ExternalSection external={figures.external} owner={owner} />
          )}
          {keep.internal && figures.internal.types.length > 0 && (
            <InternalSection internal={figures.internal} owner={owner} />
          )}
          {layout === 'full' && (
            <div
              className="board-tile-chart"
              style={{ height: R.chart / zoom }}
              data-testid={`board-tile-chart-${boardId}`}
              aria-hidden="true"
            />
          )}
        </>
      );
    }
  }

  const className = `board-tile rollup-tile look-${tile.look}${tile.fading ? ` fading-${tile.fading}` : ''}`;
  return (
    <div
      className={className}
      data-testid={`board-tile-${boardId}`}
      data-layout={layout}
      style={{ borderWidth: BORDER_PX / zoom, borderRadius: 16 / zoom }}
    >
      <div
        ref={panel}
        className="rollup-fit"
        style={{ width: box.w / zoom, height: box.h / zoom, padding: pad / zoom, gap: R.gap / zoom }}
      >
        {body}
      </div>
    </div>
  );
});

/** The bar layout: the bar alone, `height` screen px (`barFit`), as the jump to the board; named by its title. */
function BarButton({
  boardId,
  title,
  zoom,
  height,
  bar,
  onClick,
}: {
  boardId: string;
  title: string;
  zoom: number;
  height: number;
  bar: ReactNode;
  onClick: (e: MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      className="rollup-total"
      data-testid={`board-tile-head-${boardId}`}
      aria-label={title}
      title={title}
      style={{ height: height / zoom }}
      onClick={onClick}
    >
      {bar}
    </button>
  );
}

/** A story map's figure: a name and its count, as text. */
function StoryRow({ zoom, testId, name, count }: { zoom: number; testId: string; name: string; count: number }) {
  return (
    <div
      className="rollup-line"
      data-testid={testId}
      data-count={count}
      style={{ ...rowStyle('line', zoom), gap: 6 / zoom }}
    >
      <span className="share-name" style={{ ...TRUNCATE, flex: '1 1 auto' }}>
        {name}
      </span>
      <span className="share-count" style={KEEP}>
        {count}
      </span>
    </div>
  );
}
