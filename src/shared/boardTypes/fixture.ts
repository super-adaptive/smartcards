// Test-only: never registered by the server. A second board type that proves the contract (design, "test-strip").
import { CARD_W, DEFAULT_LANE_H, FRAME_MARGIN, FRAME_TITLE_H, GAP } from '../layout';
import type { Board, Command } from '../types';
import type { BoardType } from './api';
import { mainBoardType } from './main';
import { boardTypeRegistry } from './registry';

export const STRIP = 'test-strip';

/** One lane of cards packed left to right: sorted by x then id, a `card.move` for each card not already in place. */
export function packStrip(board: Board): Command[] {
  const sorted = [...board.cards].sort((a, b) => a.x - b.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const steps: Command[] = [];
  sorted.forEach((card, i) => {
    const x = GAP + i * (CARD_W + GAP);
    if (card.x !== x || card.y !== GAP)
      steps.push({ type: 'card.move', cardId: card.id, laneId: card.laneId, zoneId: card.zoneId, x, y: GAP });
  });
  return steps;
}

export const stripBoardType: BoardType = {
  id: STRIP,
  name: 'Strip',
  commands: [
    'batch',
    'board.addAdmin',
    'board.removeAdmin',
    'board.addEditor',
    'board.removeEditor',
    'board.setEditing',
    'board.retireLegacy',
    'board.delete',
    'board.restore',
    'card.update',
    'config.update',
    'card.create',
    'card.setStatus',
    'card.toggleDone',
    'card.move',
    'card.delete',
    'card.restore',
    'note.add',
    'note.remove',
    'note.restore',
    'lane.create',
    'lane.update',
    'lane.delete',
  ],
  layout: {
    frameSize: (board) => ({
      width: 2 * FRAME_MARGIN + GAP + Math.max(1, board.cards.length) * (CARD_W + GAP),
      height: FRAME_TITLE_H + DEFAULT_LANE_H + FRAME_MARGIN,
    }),
  },
  settle: [packStrip],
  validate(board) {
    const errors: string[] = [];
    if (board.lanes.length > 1) errors.push('a strip board has at most one lane');
    if (board.zones.length) errors.push('a strip board has no columns');
    if (board.relations.length) errors.push('a strip board has no relations');
    // Main's checkWrite guards value-card links; a type without value cards must refuse them itself.
    if (board.cards.some((c) => c.valueCardIds?.length)) errors.push('a strip board has no value cards');
    return errors;
  },
  crossBoard: {
    cloneTo: [],
    cloneFrom: [],
    transferTo: ['main'],
    transferFrom: [],
    linkTo: ['main'],
    linkFrom: ['main'],
  },
};

export const stripRegistry = boardTypeRegistry(mainBoardType, stripBoardType);
