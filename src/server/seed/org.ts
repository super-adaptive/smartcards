/**
 * The Meridian Freight organisation seed (`bun run seed --org`): accounts, two canvases with their canvas admins, five
 * boards with their board admins (one restricted to named editors) and a story map, written through the server's own apply path so every change is logged with its actor. A seed-only clock
 * moves back in time between steps, so the history spans the six weeks before its end (`SEED_NOW` unless the caller
 * gives one) and is the same on every run with the same end.
 * The content is in `meridian.ts`.
 */

import { LOCAL_ISSUER, type User } from '../../shared/accounts';
import { areaAround } from '../../shared/areas';
import { CARD_H, DEFAULT_LANE_H, GAP } from '../../shared/layout';
import { initialsOf } from '../../shared/people';
import { can } from '../../shared/permissions';
import { boardRole } from '../../shared/roles';
import type { Actor, Command, Id, OwnerRef, Person } from '../../shared/types';
import { hashPassword } from '../auth/passwords';
import { createToken } from '../auth/tokens';
import type { BoardStore } from '../store';
import { seedClock } from './clock';
import {
  AREAS,
  type At,
  BOARDS,
  type BoardSeed,
  CANVAS,
  CANVAS_ADMINS,
  CLONES,
  DELETED,
  type Key,
  LINKS,
  MOVED,
  PLANNER,
  SANDBOX,
  SANDBOX_BOARD,
  SEED_PASSWORD,
  STORY_MAP,
  USERS,
} from './meridian';

export { SEED_PASSWORD };

export const ORG_HAS_ACCOUNTS = 'this store already has accounts; --org seeds an empty one';

const SEED_BY: Actor = { kind: 'agent', agentId: 'seed', initiative: 'self' };
const COLUMN_WIDTH = 480;
const STAGING_Y = 50_000;

const userOf = (key: Key) => USERS.find((u) => u.key === key)!;
const idOf = (key: Key) => userOf(key).id;

const actorOf = (key: Key): Actor =>
  key === 'planner'
    ? { kind: 'agent', agentId: PLANNER.agentId, initiative: 'request', onBehalfOf: PLANNER.onBehalfOf }
    : { kind: 'person', personId: idOf(key) };

const personOf = (key: Key): Person => ({
  id: idOf(key),
  name: userOf(key).name,
  initials: initialsOf(userOf(key).name),
});
const ownerRef = (key: Key): OwnerRef => ({ kind: 'person', id: idOf(key) });

/** Cards that fit side by side in a column of `COLUMN_WIDTH`, and in a lane without columns. */
const PER_ROW_IN_COLUMN = 2;
const PER_ROW_IN_LANE = 6;
const ROW_H = CARD_H + GAP;

/** Room for the most crowded column of a lane (cards and clones), so the lane never cuts a card off as it fills. */
function laneHeight(b: BoardSeed, laneId: Id): number {
  const perColumn = new Map<string, number>();
  const count = (zone: string | null | undefined) => perColumn.set(zone ?? '', (perColumn.get(zone ?? '') ?? 0) + 1);
  for (const c of b.cards) if (c.lane === laneId) count(c.col);
  for (const k of CLONES) if (k.host === b.id && k.lane === laneId) count(k.zone);
  const perRow = b.columns.length > 0 ? PER_ROW_IN_COLUMN : PER_ROW_IN_LANE;
  const rows = Math.ceil(Math.max(1, ...perColumn.values()) / perRow);
  return Math.max(DEFAULT_LANE_H, 2 * GAP + rows * ROW_H);
}

interface SeedEvent {
  at: At;
  run: () => Promise<unknown>;
}

/**
 * Writes the Meridian Freight organisation into the store the factory opens and returns a token for the org admin.
 * The factory gets the seed clock (as `StoreOptions.now`) and a counter for ids the store makes itself, so two runs on
 * two empty stores write the same ids and the same timestamps. `end` is when the history ends (default `SEED_NOW`):
 * the dev and demo seeds pass the hour they run, so a burn-up's velocity window (counted back from the real now) falls
 * on the seeded weeks. Refuses a store that already has accounts.
 */
export async function seedOrg(
  storeFactory: (now: () => string, newId: () => Id) => Promise<BoardStore>,
  end?: string,
): Promise<{ adminToken: string }> {
  const clock = seedClock(end);
  let ids = 0;
  const store = await storeFactory(clock.now, () => `s-${String(++ids).padStart(5, '0')}`);
  try {
    if ((await store.accounts.listUsers()).length > 0) throw new Error(ORG_HAS_ACCOUNTS);
    return await write(store, clock);
  } finally {
    await store.close();
  }
}

async function write(store: BoardStore, clock: ReturnType<typeof seedClock>): Promise<{ adminToken: string }> {
  const admin = actorOf('admin');
  const { canvases } = store;
  const events: SeedEvent[] = [];
  const at = (when: At, run: () => Promise<unknown>) => events.push({ at: when, run });
  const apply = (boardId: Id, by: Key, command: Command) => store.apply(boardId, command, actorOf(by));

  // The install: accounts, a token for the admin and one for Dana's planning agent, the canvases and their admins.
  clock.at(42, 9);
  const passwordHash = await hashPassword(SEED_PASSWORD);
  for (const u of USERS) {
    const now = store.now();
    const user: User = {
      id: u.id,
      issuer: LOCAL_ISSUER,
      subject: u.email,
      email: u.email,
      name: u.name,
      role: u.orgAdmin ? 'admin' : 'viewer',
      orgAdmin: u.orgAdmin === true,
      disabled: false,
      createdAt: now,
      lastLoginAt: now,
      kind: u.kind,
      passwordHash,
    };
    await store.accounts.putUser(user, [
      {
        at: now,
        actor: SEED_BY,
        event: { type: 'account.create', userId: u.id, email: u.email, name: u.name, kind: u.kind },
      },
    ]);
  }
  const { secret: adminToken } = await createToken(store.accounts, 'u-admin', 'Seed admin', store.now);
  await createToken(store.accounts, PLANNER.onBehalfOf, PLANNER.tokenName, store.now);

  await canvases.create(CANVAS.id, CANVAS.name, CANVAS.description, admin);
  await canvases.create(SANDBOX.id, SANDBOX.name, SANDBOX.description, admin);
  for (const [canvas, keys] of CANVAS_ADMINS) {
    for (const key of keys) await canvases.apply(canvas, { type: 'canvas.addAdmin', userId: idOf(key) }, admin);
  }

  // The boards: set up, then filled card by card over the weeks.
  const setUp = (b: BoardSeed) =>
    at(b.setup, async () => {
      await canvases.createBoard(CANVAS.id, b.id, b.title, admin);
      await apply(b.id, b.admin, { type: 'config.update', patch: { people: [personOf(b.admin)] } });
      await apply(b.id, b.admin, { type: 'board.addAdmin', userId: idOf(b.admin) });
      for (const key of b.editors ?? []) await apply(b.id, b.admin, { type: 'board.addEditor', userId: idOf(key) });
      if (b.editors) await apply(b.id, b.admin, { type: 'board.setEditing', editing: 'named' });
      await apply(b.id, b.admin, {
        type: 'config.update',
        patch: {
          description: b.description,
          people: b.roster.map(personOf),
          agents: [{ id: PLANNER.agentId, name: PLANNER.name }],
        },
      });
      for (const c of b.columns) {
        const { id, name, ...look } = c;
        await apply(b.id, b.admin, { type: 'zone.add', zone: { id, name, ...look } });
      }
      if (b.columns.length > 0) {
        // The first column spans the whole lane when it is made: give every column the same width, then fit the lanes.
        for (const c of b.columns) {
          await apply(b.id, b.admin, { type: 'zone.update', zoneId: c.id, patch: { width: COLUMN_WIDTH } });
        }
        await apply(b.id, b.admin, {
          type: 'config.update',
          patch: { layout: { headerWidth: 260, contentWidth: b.columns.length * COLUMN_WIDTH } },
        });
      }
      await apply(b.id, b.admin, {
        type: 'batch',
        commands: b.lanes.flatMap((lane): Command[] => [
          { type: 'lane.create', lane: { id: lane.id, title: lane.title, height: laneHeight(b, lane.id) } },
          ...lane.goals.map(
            (g): Command => ({
              type: 'valueCard.add',
              laneId: lane.id,
              valueCard: { id: g.id, title: g.title, target: g.target ?? null },
            }),
          ),
        ]),
      });
      if (b.widgets?.length) {
        await apply(b.id, b.admin, {
          type: 'batch',
          commands: b.widgets.map(
            (w): Command => ({
              type: 'widget.add',
              widget: {
                laneId: w.lane,
                kind: w.kind ?? 'burnup',
                ...(w.goal && { valueCardId: w.goal }),
                ...(w.weeks && { weeks: w.weeks }),
              },
            }),
          ),
        });
      }
    });

  for (const b of BOARDS) {
    setUp(b);
    for (const c of b.cards) {
      at(c.at, () =>
        apply(b.id, c.by, {
          type: 'card.create',
          card: {
            id: c.id,
            laneId: c.lane,
            zoneId: c.col ?? null,
            title: c.title,
            statusId: c.status ?? 'not-started',
            typeId: c.type ?? null,
            priority: c.prio ?? null,
            owner: c.owner ? ownerRef(c.owner) : null,
            description: c.text ?? '',
            ...(c.goals && !c.planned ? { valueCardIds: c.goals } : {}),
          },
        }),
      );
      if (c.goals && c.planned) {
        const { at: when, by } = c.planned;
        at(when, () => apply(b.id, by, { type: 'card.update', cardId: c.id, patch: { valueCardIds: c.goals } }));
      }
      for (const [when, statusId, by] of c.via ?? []) {
        at(when, () => apply(b.id, by, { type: 'card.setStatus', cardId: c.id, statusId }));
      }
      for (const [when, by, text] of c.notes ?? []) {
        at(when, () => apply(b.id, by, { type: 'note.add', cardId: c.id, text }));
      }
    }
    for (const [id, typeId, from, to, when, by] of b.relations) {
      at(when, () => apply(b.id, by, { type: 'relation.add', relation: { id, typeId, from, to } }));
    }
    for (const lane of b.lanes) {
      for (const g of lane.goals) {
        if (g.achieved) {
          const { at: when, by } = g.achieved;
          at(when, () =>
            apply(b.id, by, { type: 'valueCard.setAchieved', laneId: lane.id, valueCardId: g.id, achieved: true }),
          );
        }
      }
    }
  }

  // One card moved between boards: until a move command exists (phase 5) it is deleted here and made there with a note
  // saying so; the card on the other board is `pe-2`, made at the same time.
  at(MOVED.at, () => apply(MOVED.from, MOVED.by, { type: 'card.delete', cardId: MOVED.card }));

  // The story map beside Customer Experience, shared as its main board is: columns feeding its lanes, stories in slots,
  // then a release.
  const map = STORY_MAP;
  at(map.setup, async () => {
    await canvases.createBoard(CANVAS.id, map.id, map.title, admin, {
      type: 'story-map',
      mainBoardId: map.main,
    });
    await apply(map.id, map.admin, { type: 'config.update', patch: { people: [personOf(map.admin)] } });
    await apply(map.id, map.admin, {
      type: 'config.update',
      patch: {
        description: 'The journey behind Customer Experience 2027, released into its lanes.',
        people: map.roster.map(personOf),
      },
    });
    for (const c of map.columns) {
      await apply(map.id, map.admin, {
        type: 'storyMap.addColumn',
        column: { id: c.id, name: c.name },
        laneId: c.lane,
      });
    }
  });
  for (const s of map.stories) {
    at(s.at, () =>
      apply(map.id, s.by, { type: 'storyMap.add', card: { id: s.id, title: s.title }, zoneId: s.col, slot: s.slot }),
    );
  }
  at([map.release[0], map.release[1] - 1], () =>
    apply(map.id, map.releasedBy, { type: 'storyMap.setSlice', slice: map.slice }),
  );
  at(map.release, () => apply(map.id, map.releasedBy, { type: 'storyMap.release' }));

  // Linked clones (the last is of a card that is later deleted) and the card deletion that makes a placeholder.
  for (const k of CLONES) {
    at(k.at, () =>
      apply(k.host, k.by, {
        type: 'clone.add',
        clone: {
          id: k.id,
          of: { boardId: k.of[0], cardId: k.of[1] },
          laneId: k.lane,
          ...(k.zone ? { zoneId: k.zone } : {}),
        },
      }),
    );
  }
  at(DELETED.at, () => apply(DELETED.board, DELETED.by, { type: 'card.delete', cardId: DELETED.card }));

  // Cross-board links, asked under the real roles: where the asker cannot write on the other board the link waits for
  // that board's admin, who approves it an hour later (or refuses it, or has not answered yet).
  const adminOf = (boardId: Id): Key => (boardId === map.id ? map.admin : BOARDS.find((x) => x.id === boardId)!.admin);
  for (const l of LINKS) {
    at(l.at, async () => {
      const asker = (await store.accounts.getUser(idOf(l.by)))!;
      // The seed runs without an override (R14).
      const mayWrite = (_canvasId: Id, boardId: Id) => can(boardRole(asker, store.get(boardId), false), 'write');
      await canvases.apply(
        CANVAS.id,
        {
          type: 'link.add',
          link: {
            id: l.id,
            typeId: l.type,
            from: { boardId: l.from[0], cardId: l.from[1] },
            to: { boardId: l.to[0], cardId: l.to[1] },
          },
          via: 'from',
        },
        actorOf(l.by),
        { mayWrite },
      );
    });
    const decide = (state: 'active' | 'rejected', when: At, by: Key) =>
      at(when, async () => {
        const link = canvases.link(CANVAS.id, l.id);
        if (link?.state === 'pending') {
          await canvases.apply(CANVAS.id, { type: 'link.decide', linkId: l.id, state }, actorOf(by));
        }
      });
    if (l.refused) decide('rejected', l.refused.at, l.refused.by);
    else if (!l.pending) decide('active', [l.at[0], l.at[1] + 1], adminOf(l.to[0]));
  }

  // The sandbox canvas: one board with a couple of cards.
  at([42, 10], async () => {
    await canvases.createBoard(SANDBOX.id, SANDBOX_BOARD.id, SANDBOX_BOARD.title, admin);
    await apply(SANDBOX_BOARD.id, 'admin', { type: 'config.update', patch: { people: [personOf('admin')] } });
    await apply(SANDBOX_BOARD.id, 'admin', { type: 'board.addAdmin', userId: idOf('admin') });
    await apply(SANDBOX_BOARD.id, 'admin', {
      type: 'batch',
      commands: [
        { type: 'lane.create', lane: { id: 'practice', title: 'Try it out' } },
        { type: 'valueCard.add', laneId: 'practice', valueCard: { id: 'g-practice', title: 'Know your way around' } },
        ...SANDBOX_BOARD.cards.map(
          (c): Command => ({ type: 'card.create', card: { id: c.id, laneId: 'practice', title: c.title } }),
        ),
      ],
    });
  });

  // The room is laid out last, when every board has its final size: departments as areas, left to right.
  at([1, 9], async () => {
    const sizeOf = (id: Id) => store.framesOnCanvas(CANVAS.id).find((f) => f.id === id)!;
    // Frames never overlap, so every board first steps out of the way, below the room, before the final places are taken.
    let parkedAt = STAGING_Y;
    for (const { id } of store.framesOnCanvas(CANVAS.id)) {
      await canvases.apply(CANVAS.id, { type: 'canvas.placeBoard', boardId: id, x: 0, y: parkedAt }, admin);
      parkedAt += sizeOf(id).height + GAP;
    }
    let x = 0;
    for (const area of AREAS) {
      const ids = [...BOARDS.filter((b) => b.area === area.id).map((b) => b.id)];
      if (area.id === 'commercial') ids.push(map.id);
      const frames = [];
      for (const id of ids) {
        const size = sizeOf(id);
        await canvases.apply(CANVAS.id, { type: 'canvas.placeBoard', boardId: id, x, y: 0 }, admin);
        frames.push({ x, y: 0, w: size.width, h: size.height });
        x += size.width + 160;
      }
      const r = areaAround(frames);
      await canvases.apply(
        CANVAS.id,
        {
          type: 'area.add',
          area: {
            id: area.id,
            title: area.title,
            color: area.color,
            x: Math.round(r.x),
            y: Math.round(r.y),
            width: Math.round(r.w),
            height: Math.round(r.h),
          },
          boardIds: ids,
        },
        admin,
      );
      x += 400;
    }
  });

  // Oldest first; the same hour keeps the order the steps were registered in.
  const ordered = events
    .map((e, i) => ({ e, i }))
    .sort((a, b) => b.e.at[0] - a.e.at[0] || a.e.at[1] - b.e.at[1] || a.i - b.i);
  for (const { e } of ordered) {
    clock.at(e.at[0], e.at[1]);
    await e.run();
  }
  return { adminToken };
}
