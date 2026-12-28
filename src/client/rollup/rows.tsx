import type { CSSProperties, ReactNode } from 'react';
import { type Figures, pctDone } from '../../shared/rollup';
import { ROW_PX, ROW_TEXT } from './fit';

/**
 * The rows both roll-up tiles draw. Every size is written in flow units from screen px at the stepped zoom, and a text
 * row is exactly as tall, with its text exactly as large, as `fit.ts` measured it.
 */

const R = ROW_PX;

/** Text that never wraps: it is cut with an ellipsis where its row ends. */
export const TRUNCATE: CSSProperties = {
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
};
/** A badge that is never cut: the text beside it gives way first. */
export const KEEP: CSSProperties = { flex: '0 0 auto' };

export const pctText = (f: Figures) => {
  const p = pctDone(f);
  return p === null ? '–' : `${p}%`;
};

export type RowKind = keyof typeof ROW_TEXT;

/** A text row's height, font size and line height, as `fit.ts` measured the row. */
export const rowStyle = (kind: RowKind, zoom: number): CSSProperties => ({
  height: R[kind] / zoom,
  fontSize: ROW_TEXT[kind].fontPx / zoom,
  lineHeight: ROW_TEXT[kind].lineHeight,
});

export function Line({ zoom, kind = 'line', children }: { zoom: number; kind?: RowKind; children: ReactNode }) {
  return (
    <div className="rollup-line" style={{ ...rowStyle(kind, zoom), gap: 6 / zoom }}>
      {children}
    </div>
  );
}

export const Name = ({ title }: { title: string }) => (
  <span style={{ ...TRUNCATE, flex: '1 1 auto', fontWeight: 600 }}>{title}</span>
);

/**
 * A bar's segments, as shares of `total`, in a fixed palette: boards' own status colours differ per board. `height` is
 * screen px (`ROW_PX.bar` unless the bar layout gives way in a small box, `barFit`).
 */
export function Bar({
  zoom,
  parts,
  total,
  height = R.bar,
}: {
  zoom: number;
  parts: [string, number][];
  total: number;
  height?: number;
}) {
  return (
    <span className="rollup-bar" aria-hidden="true" style={{ height: height / zoom, borderRadius: height / 2 / zoom }}>
      {parts.map(([role, n]) =>
        n > 0 && total > 0 ? (
          <span key={role} className={`role-${role}`} style={{ width: `${(100 * n) / total}%` }} />
        ) : null,
      )}
    </span>
  );
}

export const statusParts = (f: Figures): [string, number][] => [
  ['done', f.done],
  ['attention', f.attention],
  ['open', f.open],
  ['dropped', f.dropped],
];

/** A bar, and a small red dot after it when something is blocked; `height` as `Bar`'s. */
export function BarLine({
  zoom,
  f,
  blocked,
  height = R.bar,
}: {
  zoom: number;
  f: Figures | null;
  blocked: boolean;
  height?: number;
}) {
  return (
    <div className="rollup-barline" style={{ height: height / zoom, gap: 4 / zoom }}>
      <Bar zoom={zoom} parts={f ? statusParts(f) : []} total={f?.cards ?? 0} height={height} />
      {blocked && <span className="rollup-dot small" style={{ width: height / zoom, height: height / zoom }} />}
    </div>
  );
}

/** A red dot with a count of blocked cards. */
export function Dot({ zoom, n }: { zoom: number; n: number }) {
  return (
    <span
      className="rollup-dot"
      style={{
        minWidth: 16 / zoom,
        height: 16 / zoom,
        padding: `0 ${4 / zoom}px`,
        fontSize: 10 / zoom,
        lineHeight: `${16 / zoom}px`,
      }}
    >
      {n}
    </span>
  );
}

/** "Not live": the board is past the subscription cap. */
export function NotLiveBadge({ zoom, testId }: { zoom: number; testId: string }) {
  return (
    <span
      className="rollup-not-live"
      data-testid={testId}
      style={{ ...KEEP, fontSize: 12 / zoom, lineHeight: 1.3, padding: `0 ${5 / zoom}px` }}
    >
      Not live
    </span>
  );
}
