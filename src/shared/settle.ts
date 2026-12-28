import { allLinkedProgress } from './derive';
import type { Board, Command } from './types';

/** `card.update`s that drop links to value cards that are gone or sit in another lane than the card (moves, removals, restores). */
export function dropLinkSteps(board: Board): Command[] {
  const steps: Command[] = [];
  for (const card of board.cards) {
    if (!card.valueCardIds?.length) continue;
    const lane = board.lanes.find((l) => l.id === card.laneId);
    const valid = card.valueCardIds.filter((id) => lane?.valueCards.some((v) => v.id === id));
    if (valid.length !== card.valueCardIds.length) {
      steps.push({ type: 'card.update', cardId: card.id, patch: { valueCardIds: valid } });
    }
  }
  return steps;
}

/** Achieve value cards whose linked cards are all done; un-achieve automatic achieves that stopped being true. */
export function achieveSteps(board: Board): Command[] {
  const progress = allLinkedProgress(board);
  const steps: Command[] = [];
  for (const lane of board.lanes) {
    for (const v of lane.valueCards) {
      const p = progress.get(v.id);
      if (!p) continue;
      const complete = p.total > 0 && p.done === p.total;
      if (!v.achieved && complete) {
        steps.push({ type: 'valueCard.setAchieved', laneId: lane.id, valueCardId: v.id, achieved: true, auto: true });
      } else if (v.achieved && v.auto && !complete) {
        steps.push({ type: 'valueCard.setAchieved', laneId: lane.id, valueCardId: v.id, achieved: false });
      }
    }
  }
  return steps;
}

/** Links a write sets must point at value cards of the card's own lane, judged on the board the write leaves. At most one message. */
export function checkValueCardLinks(board: Board, resolved: Command): string[] {
  const inner = resolved.type === 'batch' ? resolved.commands : [resolved];
  for (const c of inner) {
    const ids =
      c.type === 'card.update' ? c.patch?.valueCardIds : c.type === 'card.create' ? c.card.valueCardIds : undefined;
    if (!ids) continue;
    const cardId = c.type === 'card.update' ? c.cardId : (c as Extract<Command, { type: 'card.create' }>).card.id;
    const card = board.cards.find((x) => x.id === cardId);
    const lane = board.lanes.find((l) => l.id === card?.laneId);
    for (const id of ids) {
      if (!lane?.valueCards.some((v) => v.id === id)) {
        return [`value card "${id}" is not a value card of lane "${card?.laneId}"`];
      }
    }
  }
  return [];
}
