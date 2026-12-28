import type { MouseEvent, ReactNode } from 'react';
import type { LinkShare, ShareRow, TypeShare } from '../../shared/rollup';
import type { Id } from '../../shared/types';
import { KEEP, rowStyle, TRUNCATE } from './rows';
import type { JumpRow } from './tiles';

/** What a click on a figure row does. */
export type RowClick = (row: JumpRow) => (e: MouseEvent) => void;

/** Screen px: the share bar at the end of a row. */
const SHARE_BAR_W = 28;
const SHARE_BAR_H = 4;

/**
 * A titled block of a board tile: a section head row and its rows, stacked with no gap, so it is exactly as tall as
 * `fit.ts` measured it (`sectionHead + rows * row`). Left out by the caller when it has no rows.
 */
export function Section({ title, zoom, children }: { title: string; zoom: number; children: ReactNode }) {
  return (
    <section className="share-section">
      <h4 className="share-title rollup-line" style={rowStyle('sectionHead', zoom)}>
        <span style={TRUNCATE}>{title}</span>
      </h4>
      {children}
    </section>
  );
}

/**
 * One list of figure rows, each one status row high: an optional label ("Out", "In"), the name (cut with an ellipsis),
 * the count, the share as a number and as a short bar in the row's own colour; the count, share and bar are never cut.
 * Every row carries `data-count` and `data-pct` and is a button that jumps to `target`.
 */
export function ShareRows({
  rows,
  testPrefix,
  zoom,
  jump,
  target,
  label,
}: {
  rows: readonly ShareRow[];
  /** Row test ids are `<testPrefix>-<row id>`. */
  testPrefix: string;
  zoom: number;
  jump: RowClick;
  target: JumpRow;
  label?: string;
}) {
  return (
    <>
      {rows.map((r) => (
        <button
          key={r.id}
          type="button"
          className="share-row rollup-line"
          data-testid={`${testPrefix}-${r.id}`}
          data-count={r.count}
          data-pct={r.pct}
          style={{ ...rowStyle('status', zoom), gap: 6 / zoom, paddingLeft: 6 / zoom, paddingRight: 4 / zoom }}
          onClick={jump(target)}
        >
          {label && (
            <span className="share-label" style={KEEP}>
              {label}
            </span>
          )}
          <span className="share-name" style={{ ...TRUNCATE, flex: '1 1 auto' }}>
            {r.name}
          </span>
          <span className="share-count" style={KEEP}>
            {r.count}
          </span>
          <span className="share-pct" style={KEEP}>
            {r.pct}%
          </span>
          <span
            className="share-bar"
            aria-hidden="true"
            style={{ ...KEEP, width: SHARE_BAR_W / zoom, height: SHARE_BAR_H / zoom, borderRadius: SHARE_BAR_H / zoom }}
          >
            <span style={{ width: `${r.pct}%`, background: r.color }} />
          </span>
        </button>
      ))}
    </>
  );
}

/** Whose rows these are: test ids read `board-tile-internal-<boardId>-<typeId>` (and `-out-`, `-in-`). */
export interface RowsOwner {
  boardId: Id;
  zoom: number;
  jump: RowClick;
  target: JumpRow;
}

const rowsProps = (owner: RowsOwner, kind: string) => ({
  testPrefix: `board-tile-${kind}-${owner.boardId}`,
  zoom: owner.zoom,
  jump: owner.jump,
  target: owner.target,
});

/** Internal: the relations inside, per type. */
export function InternalSection({ internal, owner }: { internal: TypeShare; owner: RowsOwner }) {
  return (
    <Section title="Internal" zoom={owner.zoom}>
      <ShareRows rows={internal.types} {...rowsProps(owner, 'internal')} />
    </Section>
  );
}

/** External: the links to other boards, Out rows then In rows, each labelled. */
export function ExternalSection({ external, owner }: { external: LinkShare; owner: RowsOwner }) {
  return (
    <Section title="External" zoom={owner.zoom}>
      <ShareRows rows={external.out} label="Out" {...rowsProps(owner, 'out')} />
      <ShareRows rows={external.in} label="In" {...rowsProps(owner, 'in')} />
    </Section>
  );
}

/** How many rows External draws. */
export const externalRows = (external: LinkShare) => external.out.length + external.in.length;
