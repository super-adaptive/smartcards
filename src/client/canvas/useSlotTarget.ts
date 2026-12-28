import { useCallback, useState } from 'react';
import type { SlotTarget } from '../storyMap/storyMap';

const same = (a: SlotTarget | null, b: SlotTarget | null) =>
  a === b || (!!a && !!b && a.boardId === b.boardId && a.zoneId === b.zoneId && a.slot === b.slot);

/**
 * The slot a drag is over on a story map. `set` is called on every pointer move and changes state only when the slot
 * does, so a drag costs one render per slot crossed, not one per frame.
 */
export function useSlotTarget() {
  const [target, setTarget] = useState<SlotTarget | null>(null);
  const set = useCallback((next: SlotTarget | null) => setTarget((was) => (same(was, next) ? was : next)), []);
  const clear = useCallback(() => setTarget(null), []);
  return { target, set, clear };
}
