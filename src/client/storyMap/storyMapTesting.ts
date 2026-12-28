/** Test fixtures for the client's story map suites: a story map built the way the store builds one. */
import { BUILT_IN_BOARD_TYPES } from '../../shared/boardTypes/registry';
import { applyCommand } from '../../shared/commands';
import { createBoard } from '../../shared/defaults';
import { boardLayout, CARD_H, CARD_W, GAP } from '../../shared/layout';
import { initStoryMap, slotX, slotY } from '../../shared/storyMap';
import { asPerson, cardFixture, ctx } from '../../shared/testing';
import type { Board, Command, Id } from '../../shared/types';

/** A story map `map` of main board `main`, with columns `a` (feeds lane `l1`) and `b` (feeds `l2`) and the cards given. */
export function storyMapFixture(cards: Record<Id, [zoneId: Id, slot: number]> = {}): Board {
  const main = createBoard('main', 'Delivery');
  main.lanes = [
    { id: 'l1', title: 'Discovery', height: 240, valueCards: [] },
    { id: 'l2', title: 'Build', height: 240, valueCards: [] },
  ];
  const made = initStoryMap(createBoard('map', 'Map'), { linked: main });
  if (Array.isArray(made)) throw new Error(made.join('; '));
  made.people = [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }];
  let board = made;
  for (const [id, laneId] of [
    ['a', 'l1'],
    ['b', 'l2'],
  ] as const) {
    const cmd: Command = { type: 'storyMap.addColumn', column: { id, name: `Column ${id}` }, laneId };
    board = applyCommand(board, cmd, {
      actor: asPerson,
      ...ctx(),
      boardTypes: BUILT_IN_BOARD_TYPES,
      linkedLanes: () => ['l1', 'l2'],
    }).board;
  }
  board = structuredClone(board);
  for (const [id, [zoneId, slot]] of Object.entries(cards)) {
    board.cards.push(cardFixture({ id, laneId: 'story', zoneId, x: slotX(board, zoneId), y: slotY(slot) }));
  }
  board.lanes[0]!.height = 2000;
  return board;
}

/** The rect, relative to the board's origin, of a card sitting in `slot` of column `zoneId`. */
export function rectAtSlot(board: Board, zoneId: Id, slot: number) {
  const zone = board.zones.find((z) => z.id === zoneId)!;
  return { x: boardLayout(board).headerWidth + zone.x + GAP, y: slotY(slot), w: CARD_W, h: CARD_H };
}
