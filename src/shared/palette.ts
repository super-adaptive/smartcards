// The light theme's board colours, shared by the server's renderer (#56). `src/client/styles.css` keeps them as CSS
// variables; `palette.test.ts` fails when the two disagree.

import type { ColumnTint } from './columns';

export const PALETTE = {
  ink: '#1d2330',
  paper: '#f4f5f2',
  line: '#cfd3d9',
  laneEven: 'rgba(255, 255, 255, 0.85)',
  laneOdd: 'rgba(0, 0, 0, 0.04)',
  laneHeader: 'rgba(0, 0, 0, 0.04)',
  tints: {
    slate: 'rgba(100, 116, 139, 0.1)',
    blue: 'rgba(59, 130, 246, 0.09)',
    teal: 'rgba(20, 184, 166, 0.09)',
    green: 'rgba(34, 197, 94, 0.09)',
    amber: 'rgba(245, 158, 11, 0.1)',
    orange: 'rgba(249, 115, 22, 0.09)',
    rose: 'rgba(244, 63, 94, 0.08)',
    violet: 'rgba(139, 92, 246, 0.09)',
  } satisfies Record<Exclude<ColumnTint, 'none'>, string>,
} as const;

/** The CSS variable each palette colour is in `styles.css`. */
export const PALETTE_VARIABLES: Record<string, string> = {
  '--ink': PALETTE.ink,
  '--paper': PALETTE.paper,
  '--line': PALETTE.line,
  '--lane-even': PALETTE.laneEven,
  '--lane-odd': PALETTE.laneOdd,
  '--lane-header': PALETTE.laneHeader,
  ...Object.fromEntries(Object.entries(PALETTE.tints).map(([k, v]) => [`--tint-${k}`, v])),
};
