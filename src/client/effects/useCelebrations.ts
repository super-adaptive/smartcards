import { createContext, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { celebrationFor } from '../../shared/celebrate';
import type { Actor, Board, ChangeEntry, Id, ValueCard } from '../../shared/types';
import type { Lod } from '../canvas/zoom';

export const DONE_POP_MS = 500;
export const GOAL_GLOW_MS = 800;
export const LANE_CLOSED_MS = 2500;

export interface Point {
  x: number;
  y: number;
}
export interface Rect extends Point {
  w: number;
  h: number;
}

/** Where things are on screen (client pixels); null when the thing is not on the board. */
export interface Locator {
  /** The centre of a card. */
  card: (board: Board, cardId: Id) => Point | null;
  /** The whole lane band. */
  lane: (board: Board, laneId: Id) => Rect | null;
  /** The centre of the lane's header column. */
  header: (board: Board, laneId: Id) => Point | null;
}

export type ConfettiOptions = {
  particleCount: number;
  spread: number;
  angle?: number;
  startVelocity?: number;
  scalar?: number;
  ticks?: number;
  origin: Point;
};
export type Fire = (options: ConfettiOptions) => void;

export interface CelebrationOpts {
  /** The "Animations" setting. */
  enabled: boolean;
  lod: Lod;
  locate: Locator;
  /** Replaceable for tests; the real one loads canvas-confetti on first use. */
  fire?: Fire;
}

export type ChangeSubscribe = (
  fn: (before: Board, after: Board, entry: ChangeEntry, meta: { live: boolean }) => void,
) => () => void;

/** What is celebrating right now: empty sets and no banner whenever nothing is. */
export interface CelebrationState {
  /** Cards that just turned Done: popped on their node, flashed on their tile at far zoom. */
  popIds: ReadonlySet<Id>;
  /** Value cards that just got achieved. */
  glowIds: ReadonlySet<Id>;
  /** Lanes that just closed but are still shown open until their celebration is over (the board itself is closed). */
  closingLaneIds: ReadonlySet<Id>;
  banner: string | null;
}

const NONE: ReadonlySet<Id> = new Set();
export const CelebrationContext = createContext<Pick<CelebrationState, 'popIds' | 'glowIds' | 'closingLaneIds'>>({
  popIds: NONE,
  glowIds: NONE,
  closingLaneIds: NONE,
});

/** z-index 25: above the board and its bars, below the modals and the check-in summary (30). */
const defaultFire: Fire = (options) => {
  void import('canvas-confetti')
    .then(({ default: confetti }) => confetti({ ...options, zIndex: 25, disableForReducedMotion: true }))
    .catch(() => {}); // the chunk can be gone (stale tab, offline): no confetti is not an error
};

export const prefersReducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const without = (set: ReadonlySet<Id>, ids: readonly Id[]): ReadonlySet<Id> => {
  const next = new Set(set);
  for (const id of ids) next.delete(id);
  return next;
};
const withIds = (set: ReadonlySet<Id>, ids: readonly Id[]): ReadonlySet<Id> => new Set([...set, ...ids]);

/** At most one small burst per this long: an agent closing many cards in a row must not become a storm. */
const BURST_GAP_MS = 250;
/** Keeps the sweep's origin on screen. */
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

function newlyDone(before: Board, after: Board): Id[] {
  return after.cards
    .filter((c) => {
      if (c.statusId !== after.doneStatusId) return false;
      const old = before.cards.find((o) => o.id === c.id);
      return old !== undefined && old.statusId !== before.doneStatusId;
    })
    .map((c) => c.id);
}

interface Achieved {
  laneId: Id;
  valueCard: ValueCard;
}
function newlyAchieved(before: Board, after: Board): Achieved[] {
  return after.lanes.flatMap((lane) => {
    const old = before.lanes.find((l) => l.id === lane.id);
    if (!old) return [];
    return lane.valueCards
      .filter((v) => v.achieved !== null && old.valueCards.find((o) => o.id === v.id)?.achieved === null)
      .map((valueCard) => ({ laneId: lane.id, valueCard }));
  });
}

function actorName(board: Board, actor: Actor): string {
  if (actor.kind === 'person') return board.people.find((p) => p.id === actor.personId)?.name ?? actor.personId;
  return board.agents.find((a) => a.id === actor.agentId)?.name ?? actor.agentId;
}

/**
 * Celebrations for the changes useBoard reports: a small pop and burst for a card marked Done, a medium burst and
 * glow for an achieved goal, a confetti sweep and banner for a lane that closes. `celebrationFor` decides which
 * (agents never get more than the small one). The board state itself is never delayed: this only decorates it.
 * Nothing runs while nothing celebrates: one timer per celebration, none per card.
 */
export function useCelebrations(onChange: ChangeSubscribe, opts: CelebrationOpts): CelebrationState {
  const [popIds, setPopIds] = useState<ReadonlySet<Id>>(NONE);
  const [glowIds, setGlowIds] = useState<ReadonlySet<Id>>(NONE);
  const [closingLaneIds, setClosingLaneIds] = useState<ReadonlySet<Id>>(NONE);
  const [banner, setBanner] = useState<string | null>(null);
  // The latest celebration of an id owns its end: an earlier timer must not cut a later one short.
  const latest = useRef(new Map<string, number>());
  const lastBurst = useRef(0);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());

  const later = useCallback((ms: number, fn: () => void) => {
    const timer = setTimeout(() => {
      timers.current.delete(timer);
      fn();
    }, ms);
    timers.current.add(timer);
  }, []);

  /** Shows `ids` in a set for `ms`; showing them again meanwhile restarts the clock. */
  const show = useCallback(
    (set: (fn: (s: ReadonlySet<Id>) => ReadonlySet<Id>) => void, kind: string, ids: Id[], ms: number) => {
      const token = Math.random();
      for (const id of ids) latest.current.set(`${kind}:${id}`, token);
      set((s) => withIds(s, ids));
      later(ms, () => {
        const done = ids.filter((id) => latest.current.get(`${kind}:${id}`) === token);
        for (const id of done) latest.current.delete(`${kind}:${id}`);
        set((s) => without(s, done));
      });
    },
    [later],
  );

  // Switching animations off ends whatever is playing.
  const { enabled } = opts;
  useEffect(() => {
    if (enabled) return;
    for (const timer of timers.current) clearTimeout(timer);
    timers.current.clear();
    latest.current.clear();
    setPopIds(NONE);
    setGlowIds(NONE);
    setClosingLaneIds(NONE);
    setBanner(null);
  }, [enabled]);

  useEffect(() => {
    const pending = timers.current;
    const unsubscribe = onChange((before, after, entry, { live }) => {
      // A catch-up after a reconnect replays history: celebrating it would be a storm of old news.
      if (!live) return;
      const { enabled, lod, locate, fire = defaultFire } = optsRef.current;
      if (!enabled || prefersReducedMotion()) return;
      const kind = celebrationFor(before, after, entry);
      if (kind === 'none') return;
      const confetti: Fire = (o) => optsRef.current.enabled && fire(o);

      if (kind === 'cardDone') {
        const ids = newlyDone(before, after);
        if (!ids.length) return;
        show(setPopIds, 'pop', ids, DONE_POP_MS);
        const at = locate.card(after, ids[0]!);
        const now = Date.now();
        // Far zoom has no card to animate: the tile flashes and that is all.
        if (at && lod !== 'far' && now - lastBurst.current >= BURST_GAP_MS) {
          lastBurst.current = now;
          confetti({
            particleCount: 24,
            spread: 50,
            startVelocity: 22,
            scalar: 0.8,
            origin: { x: at.x / window.innerWidth, y: at.y / window.innerHeight },
          });
        }
        return;
      }

      const achieved = newlyAchieved(before, after);
      const ids = achieved.map((a) => a.valueCard.id);
      const first = achieved[0];
      if (!first) return;

      if (kind === 'goalAchieved') {
        show(setGlowIds, 'glow', ids, GOAL_GLOW_MS);
        const at = locate.header(after, first.laneId);
        if (at) {
          confetti({
            particleCount: 70,
            spread: 80,
            origin: { x: at.x / window.innerWidth, y: at.y / window.innerHeight },
          });
        }
        return;
      }

      // laneClosed: the sweep is drawn over where the open lane was, so it comes from the board before the change.
      // The lane stays open on screen until the celebration is over, then collapses.
      show(setGlowIds, 'glow', ids, LANE_CLOSED_MS);
      show(setClosingLaneIds, 'closing', [first.laneId], LANE_CLOSED_MS);
      const stamp = first.valueCard.achieved;
      setBanner(`🎉 ${first.valueCard.title} — achieved by ${stamp ? actorName(after, stamp.by) : ''}`);
      later(LANE_CLOSED_MS, () => setBanner(null));
      const rect = locate.lane(before, first.laneId);
      if (rect) {
        const STEPS = 8;
        for (let i = 0; i < STEPS; i++) {
          later(i * 140, () =>
            confetti({
              particleCount: 28,
              spread: 70,
              startVelocity: 22,
              angle: 270, // rains down across the lane, so it reads on a lane at the very top of the screen too
              origin: {
                x: (rect.x + (rect.w * (i + 0.5)) / STEPS) / window.innerWidth,
                y: clamp(rect.y / window.innerHeight, 0.02, 0.9),
              },
            }),
          );
        }
      }
    });
    return () => {
      unsubscribe();
      for (const timer of pending) clearTimeout(timer);
      pending.clear();
    };
  }, [onChange, later, show]);

  return { popIds, glowIds, closingLaneIds, banner };
}

const SETTING_KEY = 'sab.animations';

function readSetting(): boolean {
  try {
    return localStorage.getItem(SETTING_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** One setting for every board of the canvas: the toggle in the focused board's toolbar switches them all. */
const setting = {
  on: null as boolean | null,
  listeners: new Set<() => void>(),
  get(): boolean {
    setting.on ??= readSetting();
    return setting.on;
  },
  set(next: boolean): void {
    setting.on = next;
    try {
      localStorage.setItem(SETTING_KEY, next ? 'on' : 'off');
    } catch {
      // storage blocked: the toggle still works for this session
    }
    for (const fn of setting.listeners) fn();
  },
  subscribe(fn: () => void): () => void {
    setting.listeners.add(fn);
    return () => void setting.listeners.delete(fn);
  },
};

/** The "Animations" toolbar toggle: on unless switched off, kept in localStorage (a per-viewer convenience). */
export function useAnimationsSetting(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(setting.subscribe, setting.get);
  return [on, setting.set];
}
