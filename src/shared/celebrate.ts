import { isLaneClosed } from './derive';
import type { Board, ChangeEntry } from './types';

export type Celebration = 'none' | 'cardDone' | 'goalAchieved' | 'laneClosed';

/** Compares boards, not commands, so any command that finished a card or a goal is covered. Agents never trigger more than `cardDone`. */
export function celebrationFor(before: Board, after: Board, change: ChangeEntry): Celebration {
  const cardDone = after.cards.some((c) => {
    if (c.statusId !== after.doneStatusId) return false;
    const old = before.cards.find((o) => o.id === c.id);
    return old !== undefined && old.statusId !== before.doneStatusId;
  });

  let result: Celebration = 'none';
  for (const lane of after.lanes) {
    const oldLane = before.lanes.find((l) => l.id === lane.id);
    if (!oldLane) continue;
    const newlyAchieved = lane.valueCards.some(
      (v) => v.achieved !== null && oldLane.valueCards.find((o) => o.id === v.id)?.achieved === null,
    );
    if (!newlyAchieved) continue;
    if (isLaneClosed(lane) && !isLaneClosed(oldLane)) result = 'laneClosed';
    else if (result === 'none') result = 'goalAchieved';
  }
  if (result === 'none' && cardDone) result = 'cardDone';
  if (change.actor.kind === 'agent' && result !== 'none') return 'cardDone';
  return result;
}
