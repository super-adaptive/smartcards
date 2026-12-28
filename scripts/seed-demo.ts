/**
 * Seeds a demo board into a storage (a data directory by default), through the store, so the change log is real:
 *   bun scripts/seed-demo.ts --data ./data --board demo [--cards 1000] [--title "…"] [--card-types ./card-types]
 * `--storage <url>` (or SMARTCARDS_STORAGE) picks another backend, e.g. sqlite:./boards.db.
 * `--canvas <id>` puts the board on that canvas (created, named after its id, when missing, with every enabled
 * organisation admin as canvas admin); `--x`/`--y` then place the
 * board's frame there after seeding.
 * `--boards <n>` seeds `<board>-01` … `<board>-<n>` (needs `--canvas`, not `--x`/`--y`) in one store open, each with
 * `--cards`: one process instead of n, each of which would pay a store open and the card types' compile.
 * `--areas <k>` (with `--boards`) then also puts the boards into k areas, `<board>-area-1` … `<board>-area-k`, board i in
 * area ((i - 1) mod k) + 1, each area a column of its boards, so the canvas has an area level to roll up to.
 * With `--cards` and a card types directory that holds `risk`, the board enables it and its risk cards are scored.
 * `--type brainstorm` (with `--cards`) seeds a brainstorm board instead: that many stickies in a grid on its one lane.
 * `--org` seeds the Meridian Freight organisation instead (accounts, two canvases, five boards and a story map, with six
 * weeks of back-dated history; every account's password is `meridian-2027!`). It takes only `--storage`/`--data`, and
 * refuses a store that already has accounts.
 * A data directory a running server has open is refused (its lock): stop the server, seed, start it again.
 */

import { loadCardTypes } from '../src/server/cardTypes/load';
import { seedCanvas, seedDemo } from '../src/server/seed';
import { seedEndNow } from '../src/server/seed/clock';
import { SEED_PASSWORD, seedOrg } from '../src/server/seed/org';
import { backendFromUrl, storageUrl } from '../src/server/storage/open';
import { BoardStore } from '../src/server/store';
import { AREA_MIN_H, AREA_MIN_W, AREA_PADDING, AREA_TITLE_H } from '../src/shared/areas';
import { DEFAULT_CANVAS_ID } from '../src/shared/canvas';
import { UNPLACED_GAP } from '../src/shared/framePlacement';
import { boardFrameSize } from '../src/shared/layout';
import type { Board } from '../src/shared/types';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const storage = storageUrl({ storage: arg('storage'), data: arg('data'), env: process.env });
// Only file: and sqlite: URLs are safe to print; others may hold a password, so show just the scheme.
const shown = /^(file|sqlite):/.test(storage) ? storage : `${storage.split(':')[0]}:`;

if (process.argv.includes('--org')) {
  const others = ['board', 'cards', 'title', 'card-types', 'canvas', 'x', 'y', 'boards', 'type'].filter(
    (n) => arg(n) !== undefined,
  );
  if (others.length > 0) {
    console.error(`--org takes only --storage or --data, not --${others.join(' --')}`);
    process.exit(1);
  }
  try {
    const { adminToken } = await seedOrg(
      (now, newId) => BoardStore.open(backendFromUrl(storage), { now, newId }),
      seedEndNow(),
    );
    console.log(
      `Seeded Meridian Freight in ${shown}: sign in as ann@example.test (or any account of the seed) with ${SEED_PASSWORD}`,
    );
    console.log(`Admin token (admin@example.test): ${adminToken}`);
    process.exit(0);
  } catch (e) {
    console.error(`Seeding failed: ${(e as Error).message}`);
    process.exit(1);
  }
}

const boardId = arg('board') ?? 'demo';
const cardsArg = arg('cards');
const cards = cardsArg === undefined ? undefined : Number(cardsArg);
if (cards !== undefined && (!Number.isInteger(cards) || cards < 1)) {
  console.error('--cards must be a positive whole number');
  process.exit(1);
}

const type = arg('type');
if (type !== undefined && type !== 'main' && type !== 'brainstorm') {
  console.error('--type must be main or brainstorm');
  process.exit(1);
}
if (type === 'brainstorm' && cards === undefined) {
  console.error('--type brainstorm needs --cards');
  process.exit(1);
}

const canvasId = arg('canvas');
const coords = (['x', 'y'] as const).map((name) => {
  const raw = arg(name);
  return raw === undefined ? undefined : Number(raw);
});
if (coords.some((n) => n !== undefined && !Number.isInteger(n))) {
  console.error('--x and --y must be whole numbers');
  process.exit(1);
}
if (coords.some((n) => n !== undefined) && coords.some((n) => n === undefined)) {
  console.error('--x and --y go together');
  process.exit(1);
}

const areasArg = arg('areas');
const areas = areasArg === undefined ? undefined : Number(areasArg);
if (areas !== undefined && (!Number.isInteger(areas) || areas < 1)) {
  console.error('--areas must be a positive whole number');
  process.exit(1);
}
if (areas !== undefined && arg('boards') === undefined) {
  console.error('--areas needs --boards');
  process.exit(1);
}

const boardsArg = arg('boards');
const boards = boardsArg === undefined ? undefined : Number(boardsArg);
if (boards !== undefined && (!Number.isInteger(boards) || boards < 1)) {
  console.error('--boards must be a positive whole number');
  process.exit(1);
}
if (boards !== undefined && canvasId === undefined) {
  console.error('--boards needs --canvas');
  process.exit(1);
}
if (boards !== undefined && coords.some((n) => n !== undefined)) {
  console.error('--boards cannot be combined with --x and --y');
  process.exit(1);
}

/** Columns of boards, one per area: board i (1-based) goes to area ((i - 1) mod areas) + 1, stacked top to bottom. */
async function placeInAreas(store: BoardStore, canvas: string, made: Board[], areas: number) {
  const actor = { kind: 'person', personId: 'p-dylan' } as const;
  const sizes = made.map((b) => boardFrameSize(b, new Set()));
  const columnWidth = Math.max(...sizes.map((z) => z.width)) + UNPLACED_GAP;
  const inArea = Array.from({ length: areas }, (_, k) => made.filter((_b, i) => i % areas === k));
  for (const [k, column] of inArea.entries()) {
    let y = 0;
    for (const b of column) {
      const size = sizes[made.indexOf(b)] as { width: number; height: number };
      await store.canvases.apply(canvas, { type: 'canvas.placeBoard', boardId: b.id, x: k * columnWidth, y }, actor);
      y += size.height + UNPLACED_GAP;
    }
    await store.canvases.apply(
      canvas,
      {
        type: 'area.add',
        area: {
          id: `${boardId}-area-${k + 1}`,
          title: `Area ${k + 1}`,
          x: k * columnWidth - AREA_PADDING,
          y: -AREA_TITLE_H - AREA_PADDING,
          width: AREA_MIN_W,
          height: AREA_MIN_H,
        },
        boardIds: column.map((b) => b.id),
      },
      actor,
    );
  }
}

try {
  // The repo's own card types by default: the generated boards carry scored risk cards.
  const cardTypes = await loadCardTypes(arg('card-types') ?? `${import.meta.dir}/../card-types`);
  const risk = cardTypes.get('risk');
  // Opened once, no retry: a mistyped host should fail the script, unlike the server, which waits for its database.
  const store = await BoardStore.open(backendFromUrl(storage), { cardTypes });
  // Its canvas admins are the organisation admins, so they can arrange it without the override (Ruling F-e).
  if (canvasId !== undefined) await seedCanvas(store, canvasId);
  if (boards !== undefined) {
    const pad = String(boards).length;
    let total = 0;
    const made: Board[] = [];
    for (let i = 1; i <= boards; i++) {
      const seeded = await seedDemo(store, {
        boardId: `${boardId}-${String(i).padStart(Math.max(2, pad), '0')}`,
        canvasId,
        cards,
        riskCodeType: risk?.manifest.version,
        type,
      });
      made.push(seeded);
      total += seeded.cards.length;
    }
    if (areas !== undefined) await placeInAreas(store, canvasId as string, made, areas);
    await store.close();
    console.log(`Seeded ${boards} boards "${boardId}-…" (${total} cards) on canvas ${canvasId} in ${shown}`);
    process.exit(0);
  }
  const board = await seedDemo(store, {
    boardId,
    canvasId,
    cards,
    title: arg('title'),
    riskCodeType: risk?.manifest.version,
    type,
  });
  if (coords[0] !== undefined && coords[1] !== undefined) {
    await store.canvases.apply(
      canvasId ?? DEFAULT_CANVAS_ID,
      { type: 'canvas.placeBoard', boardId: board.id, x: coords[0], y: coords[1] },
      { kind: 'person', personId: 'p-dylan' },
    );
  }
  await store.close();
  console.log(
    `Seeded "${board.title}" (${board.id}): ${board.lanes.length} lanes, ${board.cards.length} cards, ` +
      `${board.relations.length} relations, ${board.version} changes in ${shown}`,
  );
} catch (e) {
  console.error(`Seeding failed: ${(e as Error).message}`);
  process.exit(1);
}
