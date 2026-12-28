import { describe, expect, test } from 'vitest';
import { BUILT_IN_BOARD_TYPES } from './boardTypes/registry';
import { initBrainstorm } from './brainstorm';
import type { CanvasChangeEntry } from './canvas';
import { applyCommand } from './commands';
import { createBoard } from './defaults';
import { cardHistory, describeEntry, type HistoryLogs, type TitleLookup } from './history';
import { asPerson, cardFixture, ctx, makeBoard } from './testing';
import type { Actor, Board, ChangeEntry, Command, Id } from './types';

const titles: TitleLookup = {
  card: (ref) => (ref.boardId === 'b2' ? `Remote ${ref.cardId}` : null),
  board: (id) => (id === 'b2' ? 'Other board' : id === 'main' ? 'Main board' : null),
  linkType: () => null,
};

function boardWith(...cards: Parameters<typeof cardFixture>[0][]): Board {
  const b = makeBoard();
  b.people = [
    { id: 'p-dylan', name: 'Dylan', initials: 'DV' },
    { id: 'p-ann', name: 'Ann Visser', initials: 'AV' },
  ];
  b.cards = (cards.length ? cards : [{}]).map((c) => cardFixture(c));
  return b;
}

const apply = (board: Board, command: Command) => applyCommand(board, command, { actor: asPerson, ...ctx() });

/** Applies a command for real and describes what the log would hold. */
function run(board: Board, command: Command, cardId = 'c1') {
  const r = apply(board, command);
  return describeEntry(r.resolved, r.inverse, cardId, r.board, titles);
}

describe('describeEntry', () => {
  test('card.create names lane and column', () => {
    const b = makeBoard();
    expect(run(b, { type: 'card.create', card: { id: 'c1', laneId: 'lane-b', title: 'X', zoneId: 'nice' } })).toEqual([
      'Created in Lane B · Nice',
    ]);
  });

  test('card.update with title and owner', () => {
    const b = boardWith({ title: 'Old' });
    expect(
      run(b, {
        type: 'card.update',
        cardId: 'c1',
        patch: { owner: { kind: 'person', id: 'p-ann' }, title: 'New' },
      }),
    ).toEqual(['Title: “Old” → “New”', 'Owner: nobody → Ann Visser']);
  });

  test('card.update other keys', () => {
    const b = boardWith({ typeId: 'decision' });
    expect(
      run(b, {
        type: 'card.update',
        cardId: 'c1',
        patch: { typeId: null, priority: 2, description: 'x', link: 'https://a.test' },
      }),
    ).toEqual(['Type: Decision → none', 'Priority: none → 2', 'Description changed', 'Link changed']);
  });

  test('long text is cut to 80 characters', () => {
    const long = 'a'.repeat(100);
    const lines = run(boardWith({ title: long }), { type: 'card.update', cardId: 'c1', patch: { title: 'b' } });
    expect(lines).toEqual([`Title: “${'a'.repeat(80)}…” → “b”`]);
  });

  test('card.setStatus uses the board status names', () => {
    expect(run(boardWith(), { type: 'card.setStatus', cardId: 'c1', statusId: 'blocked' })).toEqual([
      'Status: Not started → Blocked',
    ]);
  });

  test('card.toggleDone', () => {
    expect(run(boardWith(), { type: 'card.toggleDone', cardId: 'c1' })).toEqual(['Status: Not started → Done']);
  });

  test('toggleDone is derived from the entry, not the current card', () => {
    const b = boardWith();
    const on = apply(b, { type: 'card.toggleDone', cardId: 'c1' });
    on.board.cards[0]!.statusId = 'blocked'; // a later change must not alter the line
    expect(describeEntry(on.resolved, on.inverse, 'c1', on.board, titles)).toEqual(['Status: Not started → Done']);
    on.board.cards[0]!.statusId = 'done';
    const off = apply(on.board, { type: 'card.toggleDone', cardId: 'c1' });
    off.board.cards[0]!.statusId = 'blocked';
    expect(describeEntry(off.resolved, off.inverse, 'c1', off.board, titles)).toEqual(['Status: Done → not done']);
    const done = boardWith({ statusId: 'done', previousStatusId: 'blocked' });
    const back = apply(done, { type: 'card.toggleDone', cardId: 'c1' });
    expect(describeEntry(back.resolved, back.inverse, 'c1', back.board, titles)).toEqual(['Status: Done → not done']);
  });

  test('a card.update that yields no other line is never empty', () => {
    const b = boardWith();
    const typeData: Command = {
      type: 'card.update',
      cardId: 'c1',
      patch: { typeData: { risk: { v: '1', data: { impact: 3 } } } },
    };
    expect(describeEntry(typeData, null, 'c1', b, titles)).toEqual(['Type data changed']);
    expect(describeEntry({ type: 'card.update', cardId: 'c1', patch: {} }, null, 'c1', b, titles)).toEqual([
      'Card updated',
    ]);
  });

  test('note.remove without its inverse has no empty quotes', () => {
    expect(describeEntry({ type: 'note.remove', cardId: 'c1', noteId: 'n' }, null, 'c1', boardWith(), titles)).toEqual([
      'Note removed',
    ]);
  });

  test('relation.reverse is direction-free and survives a later removal', () => {
    const b = boardWith({ id: 'a', title: 'A' }, { id: 'b', title: 'B' });
    const add = apply(b, { type: 'relation.add', relation: { typeId: 'blocks', from: 'a', to: 'b' } });
    const rev = apply(add.board, { type: 'relation.reverse', relationId: 'id-1' });
    expect(describeEntry(rev.resolved, rev.inverse, 'b', rev.board, titles)).toEqual(['Relation reversed with “A”']);
    const gone = apply(rev.board, { type: 'relation.remove', relationId: 'id-1' });
    expect(describeEntry(rev.resolved, rev.inverse, 'b', gone.board, titles)).toEqual(['Relation reversed']);
  });

  test('relation.retype names the new type', () => {
    const b = boardWith({ id: 'a', title: 'A' }, { id: 'b', title: 'B' });
    const add = apply(b, { type: 'relation.add', relation: { typeId: 'blocks', from: 'a', to: 'b' } });
    const r = apply(add.board, { type: 'relation.retype', relationId: 'id-1', typeId: 'needs' });
    expect(describeEntry(r.resolved, r.inverse, 'a', r.board, titles)).toEqual(['Changed link type to Needs']);
    expect(describeEntry(r.resolved, r.inverse, 'b', r.board, titles)).toEqual(['Changed link type to Needs']);
  });

  test('card.move', () => {
    const b = boardWith();
    expect(run(b, { type: 'card.move', cardId: 'c1', laneId: 'lane-b', zoneId: 'nice', x: 1000, y: 0 })).toEqual([
      'Moved to Lane B · Nice',
    ]);
    expect(run(b, { type: 'card.move', cardId: 'c1', laneId: 'lane-a', zoneId: 'must', x: 5, y: 5 })).toEqual([
      'Moved within Lane A',
    ]);
  });

  test('card.delete and card.restore', () => {
    const del = apply(boardWith(), { type: 'card.delete', cardId: 'c1' });
    expect(describeEntry(del.resolved, del.inverse, 'c1', del.board, titles)).toEqual(['Deleted']);
    expect(describeEntry(del.inverse!, del.resolved, 'c1', del.board, titles)).toEqual(['Restored']);
  });

  test('notes', () => {
    const add = apply(boardWith(), { type: 'note.add', cardId: 'c1', text: 'hello' });
    expect(describeEntry(add.resolved, add.inverse, 'c1', add.board, titles)).toEqual(['Note added: “hello”']);
    const rem = apply(add.board, add.inverse!);
    expect(describeEntry(rem.resolved, rem.inverse, 'c1', rem.board, titles)).toEqual(['Note removed: “hello”']);
    expect(describeEntry(rem.inverse!, rem.resolved, 'c1', rem.board, titles)).toEqual(['Note restored: “hello”']);
  });

  test('relations are read from the card side', () => {
    const b = boardWith({ id: 'a', title: 'A' }, { id: 'b', title: 'B' });
    const add = apply(b, { type: 'relation.add', relation: { typeId: 'blocks', from: 'a', to: 'b' } });
    expect(describeEntry(add.resolved, add.inverse, 'b', add.board, titles)).toEqual([
      'Relation added: Blocked by “A”',
    ]);
    expect(describeEntry(add.resolved, add.inverse, 'a', add.board, titles)).toEqual(['Relation added: Blocks “B”']);
    expect(describeEntry(add.resolved, add.inverse, 'zzz', add.board, titles)).toEqual([]);
    const rev = apply(add.board, { type: 'relation.reverse', relationId: 'id-1' });
    expect(describeEntry(rev.resolved, rev.inverse, 'a', rev.board, titles)).toEqual(['Relation reversed with “B”']);
    const rm = apply(add.board, add.inverse!);
    expect(describeEntry(rm.resolved, rm.inverse, 'b', rm.board, titles)).toEqual(['Relation removed: Blocked by “A”']);
  });

  test('batch keeps the lines of each sub-command in order and skips other cards', () => {
    const b = boardWith({ id: 'c1' }, { id: 'c2' });
    const r = apply(b, {
      type: 'batch',
      commands: [
        { type: 'card.setStatus', cardId: 'c1', statusId: 'blocked' },
        { type: 'note.add', cardId: 'c1', text: 'why' },
        { type: 'card.setStatus', cardId: 'c2', statusId: 'blocked' },
      ],
    });
    expect(describeEntry(r.resolved, r.inverse, 'c1', r.board, titles)).toEqual([
      'Status: Not started → Blocked',
      'Note added: “why”',
    ]);
    const other = apply(b, {
      type: 'batch',
      commands: [{ type: 'card.setStatus', cardId: 'c2', statusId: 'blocked' }],
    });
    expect(describeEntry(other.resolved, other.inverse, 'c1', other.board, titles)).toEqual([]);
  });

  test('clone commands', () => {
    const b = boardWith();
    const full = {
      id: 'k1',
      of: { boardId: 'b2', cardId: 'x' },
      laneId: 'lane-a',
      zoneId: null,
      x: 0,
      y: 0,
      createdBy: { by: asPerson, at: 'now' },
    };
    const d = (c: Command, id = 'k1') => describeEntry(c, null, id, b, titles);
    expect(d({ type: 'clone.add', clone: full })).toEqual(['Cloned onto Test board']);
    expect(d({ type: 'clone.move', cloneId: 'k1', laneId: 'lane-a', zoneId: null, x: 1, y: 1 })).toEqual([
      'Clone moved on Test board',
    ]);
    expect(d({ type: 'clone.remove', cloneId: 'k1' })).toEqual(['Clone removed from Test board']);
    expect(d({ type: 'clone.restore', clone: full })).toEqual(['Clone restored on Test board']);
    expect(d({ type: 'clone.remove', cloneId: 'k2' })).toEqual([]);
  });

  test('card.arrive and card.depart', () => {
    const b = boardWith();
    expect(
      describeEntry(
        { type: 'card.arrive', from: { boardId: 'b2', seq: 3 }, cards: [cardFixture()], heights: [] },
        null,
        'c1',
        b,
        titles,
      ),
    ).toEqual(['Moved here from Other board']);
    expect(
      describeEntry(
        { type: 'card.depart', to: { boardId: 'b2', seq: 3 }, cardIds: ['c1'], heights: [] },
        null,
        'c1',
        b,
        titles,
      ),
    ).toEqual(['Moved back to Other board']);
  });

  test('story map commands', () => {
    const b = boardWith();
    b.zones = [{ id: 'col', name: 'Discovery', x: 0, width: 300 }];
    const d = (c: Command) => describeEntry(c, null, 'i1', b, titles);
    expect(d({ type: 'storyMap.add', card: { id: 'i1', title: 'T' }, zoneId: 'col', slot: 0 })).toEqual([
      'Created in column Discovery',
    ]);
    expect(d({ type: 'storyMap.place', itemId: 'i1', zoneId: 'col', slot: 1 })).toEqual(['Placed in column Discovery']);
    const item = {
      id: 'i1',
      card: cardFixture({ id: 'i1' }),
      mainCardId: 'm1',
      laneId: 'lane-a',
      zoneId: null,
      x: 0,
      y: 0,
      index: 0,
    };
    expect(d({ type: 'storyMap.release', mainBoardId: 'main', mainSeq: 4, items: [item] })).toEqual([
      'Released to Main board',
    ]);
    expect(d({ type: 'storyMap.unrelease', releaseSeq: 5, items: [item] })).toEqual(['Release undone']);
  });

  describe('canvas links', () => {
    const link = (state: 'active' | 'pending' | 'rejected') => ({
      id: 'l1',
      typeId: 'blocks',
      from: { boardId: 'b1', cardId: 'c1' },
      to: { boardId: 'b2', cardId: 'x' },
      state,
      askedFrom: 'from' as const,
      approval: null,
      createdBy: { by: asPerson, at: 'now' },
      decidedBy: null,
    });
    const b = boardWith();
    test('link.add, pending or not', () => {
      expect(describeEntry({ type: 'link.add', link: link('active'), via: 'from' }, null, 'c1', b, titles)).toEqual([
        'Link added: Blocks “Remote x” on Other board',
      ]);
      expect(describeEntry({ type: 'link.add', link: link('pending'), via: 'from' }, null, 'c1', b, titles)).toEqual([
        'Link added: Blocks “Remote x” on Other board (pending)',
      ]);
      expect(describeEntry({ type: 'link.add', link: link('active'), via: 'from' }, null, 'zz', b, titles)).toEqual([]);
    });
    test('the other end reads the inverse', () => {
      const b2 = { ...b, id: 'b2' } as Board;
      const t: TitleLookup = { card: (r) => `T-${r.cardId}`, board: () => 'First board', linkType: () => null };
      expect(describeEntry({ type: 'link.add', link: link('active'), via: 'from' }, null, 'x', b2, t)).toEqual([
        'Link added: Blocked by “T-c1” on First board',
      ]);
    });
    test('decide names the verb when the lookup knows the type', () => {
      const ends = { from: link('active').from, to: link('active').to };
      const t: TitleLookup = { ...titles, linkType: (id) => (id === 'l1' ? 'blocks' : null) };
      expect(describeEntry({ type: 'link.decide', linkId: 'l1', state: 'active', ends }, null, 'c1', b, t)).toEqual([
        'Link accepted: Blocks “Remote x” on Other board',
      ]);
    });
    test('retype names the new type', () => {
      const swapped = { ...link('active'), typeId: 'needs' };
      expect(
        describeEntry(
          { type: 'link.retype', linkId: 'l1', typeId: 'needs', via: 'from', link: swapped, expected: link('active') },
          null,
          'c1',
          b,
          titles,
        ),
      ).toEqual(['Changed link type to Needs']);
    });
    test('decide, remove and reverse', () => {
      const ends = { from: link('active').from, to: link('active').to };
      const decide = (state: 'active' | 'rejected') =>
        describeEntry({ type: 'link.decide', linkId: 'l1', state, ends }, null, 'c1', b, titles);
      expect(decide('active')).toEqual(['Link accepted: “Remote x” on Other board']);
      expect(decide('rejected')).toEqual(['Link rejected: “Remote x” on Other board']);
      expect(
        describeEntry(
          { type: 'link.remove', linkId: 'l1', boardId: 'b1' },
          { type: 'link.add', link: link('active'), via: 'from' },
          'c1',
          b,
          titles,
        ),
      ).toEqual(['Link removed: Blocks “Remote x” on Other board']);
      const swapped = { ...link('active'), from: link('active').to, to: link('active').from };
      expect(
        describeEntry(
          { type: 'link.reverse', linkId: 'l1', via: 'from', link: swapped, expected: link('active') },
          null,
          'c1',
          b,
          titles,
        ),
      ).toEqual(['Link reversed: now Blocked by “Remote x” on Other board']);
    });
  });

  test('anything else naming the card gives its type', () => {
    const noted: Command = { type: 'clone.noted', owner: { boardId: 'b2', seq: 1, command: 'x' }, cloneIds: ['c1'] };
    expect(describeEntry(noted, null, 'c1', boardWith(), titles)).toEqual(['clone.noted']);
    expect(describeEntry({ type: 'lane.delete', laneId: 'lane-a' }, null, 'c1', boardWith(), titles)).toEqual([]);
  });
});

// Task 2: a card's history across its board, its clones, a story map's past and canvas links.
describe('cardHistory', () => {
  const CANVAS = 'cv';
  const ann: Actor = { kind: 'person', personId: 'p-ann' };
  type Slot = { board: Board; changes: ChangeEntry[] };
  const mk = (id: string, title: string): Slot => {
    const board = makeBoard();
    board.id = id;
    board.title = title;
    board.canvasId = CANVAS;
    board.people = [
      { id: 'p-dylan', name: 'Dylan', initials: 'DV' },
      { id: 'p-ann', name: 'Ann Visser', initials: 'AV' },
    ];
    return { board, changes: [] };
  };
  let minute = 0;
  const at = () => `2026-11-12T10:${String(minute++).padStart(2, '0')}:00.000Z`;

  /** Applies a real command to a slot's board and logs it. */
  function doIt(slot: Slot, command: Command, actor: Actor = asPerson, extra: Partial<ChangeEntry> = {}) {
    const r = applyCommand(slot.board, command, {
      actor,
      ...ctx(),
      boardTypes: BUILT_IN_BOARD_TYPES,
      cloneSource: () => ({ boardType: 'main', card: 'card' }),
    });
    slot.board = r.board;
    slot.changes.push({
      seq: slot.changes.length + 1,
      at: at(),
      actor,
      checkInId: null,
      command: r.resolved,
      inverse: r.inverse,
      cardIds: r.cardIds,
      ...extra,
    });
  }
  /** Logs a hand-built entry (server-built commands whose planning needs a whole store). */
  function raw(slot: Slot, command: Command, cardIds: Id[], actor: Actor = asPerson) {
    slot.changes.push({
      seq: slot.changes.length + 1,
      at: at(),
      actor,
      checkInId: null,
      command,
      inverse: null,
      cardIds,
    });
  }

  function world(slots: Slot[], canvas: CanvasChangeEntry[] = []): HistoryLogs {
    return {
      board: (id) => slots.find((s) => s.board.id === id),
      boardsOn: () => slots.map((s) => s.board.id),
      canvasChanges: () => canvas,
    };
  }

  const owner = () => {
    const a = mk('a', 'Alpha');
    doIt(a, { type: 'card.create', card: { id: 'c1', laneId: 'lane-a', title: 'First', zoneId: 'must' } });
    return a;
  };

  test('newest first, one item per change', () => {
    const a = owner();
    doIt(a, { type: 'card.setStatus', cardId: 'c1', statusId: 'blocked' }, ann);
    doIt(a, { type: 'card.update', cardId: 'c1', patch: { title: 'Second' } });
    const items = cardHistory(world([a]), 'a', 'c1')!;
    expect(items).toHaveLength(3);
    expect(items[0]!.lines[0]).toContain('Title:');
    expect(items[0]!.by).toBe('Dylan');
    expect(items[1]!.by).toBe('Ann Visser');
    expect(items[1]!.log).toBe('board');
    expect(items[2]!.lines[0]).toMatch(/^Created in/);
    expect(items[0]!.boardTitle).toBe('Alpha');
  });

  test('clones: the owner history holds clone changes; opening by the clone gives the same list; no clone.noted', () => {
    const a = owner();
    const b = mk('b', 'Beta');
    doIt(b, { type: 'clone.add', clone: { id: 'k1', of: { boardId: 'a', cardId: 'c1' }, laneId: 'lane-a' } });
    doIt(b, { type: 'clone.move', cloneId: 'k1', laneId: 'lane-b', zoneId: 'must', x: 20, y: 20 });
    doIt(a, { type: 'card.setStatus', cardId: 'c1', statusId: 'blocked' });
    // The host's reference entry for that owner change.
    raw(b, { type: 'clone.noted', owner: { boardId: 'a', seq: 2, command: 'card.setStatus' }, cloneIds: ['k1'] }, [
      'k1',
    ]);
    const logs = world([a, b]);
    const items = cardHistory(logs, 'a', 'c1')!;
    const lines = items.flatMap((i) => i.lines);
    expect(lines).toContain('Cloned onto Beta');
    expect(lines).toContain('Clone moved on Beta');
    expect(lines.filter((l) => l.startsWith('Status:'))).toHaveLength(1);
    expect(items.some((i) => i.lines.includes('clone.noted'))).toBe(false);
    expect(cardHistory(logs, 'b', 'k1')).toEqual(items);
    expect(items.find((i) => i.lines.includes('Cloned onto Beta'))!.boardId).toBe('b');
  });

  test('a deleted card still has a history that starts with Deleted', () => {
    const a = owner();
    doIt(a, { type: 'card.delete', cardId: 'c1' });
    const items = cardHistory(world([a]), 'a', 'c1')!;
    expect(items[0]!.lines).toEqual(['Deleted']);
  });

  test('unknown card and unknown board give null', () => {
    const a = owner();
    expect(cardHistory(world([a]), 'a', 'nope')).toBeNull();
    expect(cardHistory(world([a]), 'zzz', 'c1')).toBeNull();
  });

  test('a released story-map card shows its life on the map and the arrival', () => {
    const main = owner();
    const map = mk('m', 'Map');
    raw(map, { type: 'storyMap.place', itemId: 'k1', zoneId: 'must', slot: 0 }, ['k1']);
    raw(
      map,
      {
        type: 'storyMap.release',
        mainBoardId: 'a',
        mainSeq: 2,
        items: [
          {
            id: 'k1',
            card: cardFixture({ id: 'k1' }),
            mainCardId: 'c1',
            laneId: 'lane-a',
            zoneId: 'must',
            x: 0,
            y: 0,
            index: 0,
          },
        ],
      },
      ['k1'],
    );
    raw(map, { type: 'storyMap.place', itemId: 'k1', zoneId: 'nice', slot: 0 }, ['k1']); // after the release: not shown
    raw(
      main,
      {
        type: 'card.arrive',
        from: { boardId: 'm', seq: 2 },
        cards: [cardFixture({ id: 'c1' })],
        heights: [],
        people: [],
        agents: [],
      },
      ['c1'],
    );
    const items = cardHistory(world([main, map]), 'a', 'c1')!;
    const lines = items.flatMap((i) => i.lines);
    expect(lines).toContain('Moved here from Map');
    expect(lines).toContain('Placed in column Must');
    expect(lines).not.toContain('Placed in column Nice');
    const placed = items.find((i) => i.lines.includes('Placed in column Must'))!;
    expect(placed.boardId).toBe('m');
    expect(items.findIndex((i) => i.lines.includes('Moved here from Map'))).toBeLessThan(items.indexOf(placed));
  });

  test('a released clone on the story map keeps contributing: a later clone.move shows in the card history', () => {
    const main = owner();
    const map = mk('m', 'Map');
    raw(
      map,
      {
        type: 'storyMap.release',
        mainBoardId: 'a',
        mainSeq: 2,
        items: [
          {
            id: 'k1',
            card: cardFixture({ id: 'k1' }),
            mainCardId: 'c1',
            laneId: 'lane-a',
            zoneId: 'must',
            x: 0,
            y: 0,
            index: 0,
          },
        ],
      },
      ['k1'],
    );
    raw(map, { type: 'clone.move', cloneId: 'k1', laneId: 'lane-a', zoneId: 'must', x: 5, y: 5 }, ['k1']);
    raw(
      main,
      {
        type: 'card.arrive',
        from: { boardId: 'm', seq: 1 },
        cards: [cardFixture({ id: 'c1' })],
        heights: [],
        people: [],
        agents: [],
      },
      ['c1'],
    );
    const items = cardHistory(world([main, map]), 'a', 'c1')!;
    const lines = items.flatMap((i) => i.lines);
    expect(lines).toContain('Clone moved on Map');
    expect(lines.filter((l) => l.startsWith('Released to'))).toHaveLength(1);
  });

  test('canvas links: added and removed', () => {
    const a = owner();
    const b = mk('b', 'Beta');
    b.board.cards.push(cardFixture({ id: 'b1', title: 'Remote' }));
    const link = {
      id: 'l1',
      typeId: 'blocks',
      from: { boardId: 'a', cardId: 'c1' },
      to: { boardId: 'b', cardId: 'b1' },
      state: 'active',
    };
    const cmdAdd = { type: 'link.add', link, via: 'from' } as unknown as CanvasChangeEntry['command'];
    const canvas: CanvasChangeEntry[] = [
      {
        seq: 1,
        at: '2026-11-12T11:00:00.000Z',
        actor: asPerson,
        command: cmdAdd,
        inverse: { type: 'link.remove', linkId: 'l1', boardId: 'a' },
      },
      {
        seq: 2,
        at: '2026-11-12T11:05:00.000Z',
        actor: ann,
        command: { type: 'link.remove', linkId: 'l1', boardId: 'a' },
        inverse: cmdAdd,
      },
    ];
    const items = cardHistory(world([a, b], canvas), 'a', 'c1')!;
    expect(items[0]!.log).toBe('canvas');
    expect(items[0]!.boardId).toBe('a');
    expect(items[0]!.by).toBe('Ann Visser');
    expect(items[0]!.lines[0]).toMatch(/^Link removed: Blocks “Remote” on Beta/);
    expect(items[1]!.lines[0]).toMatch(/^Link added:/);
  });

  test('override stays on the item', () => {
    const a = owner();
    doIt(a, { type: 'card.setStatus', cardId: 'c1', statusId: 'blocked' }, asPerson, { override: 'o-1' });
    expect(cardHistory(world([a]), 'a', 'c1')![0]!.override).toBe('o-1');
  });

  test('a card with only a create gives one item', () => {
    expect(cardHistory(world([owner()]), 'a', 'c1')).toHaveLength(1);
  });

  describe('a cross-board move', () => {
    const moved = { toSeq: 1, cards: [], relations: [], valueRefs: [], heights: [] };
    const place = { cardId: 'c1', laneId: 'lane-b', zoneId: null, x: 20, y: 20 };

    test('the card keeps its life on the source and reads Moved here / Moved to', () => {
      const a = owner();
      const b = mk('b', 'Beta');
      doIt(a, { type: 'card.update', cardId: 'c1', patch: { title: 'Second' } });
      raw(a, { type: 'card.moveToBoard', to: 'b', places: [place], moved }, ['c1']);
      raw(
        b,
        {
          type: 'card.arrive',
          from: { boardId: 'a', seq: 3 },
          cards: [cardFixture({ id: 'c1', laneId: 'lane-b' })],
          heights: [],
        } as Command,
        ['c1'],
      );
      b.board.cards = [cardFixture({ id: 'c1', laneId: 'lane-b' })];
      doIt(b, { type: 'card.update', cardId: 'c1', patch: { title: 'Third' } });
      const items = cardHistory(world([a, b]), 'b', 'c1')!;
      const lines = items.flatMap((i) => i.lines);
      expect(lines).toContain('Moved here from Alpha');
      expect(lines).toContain('Moved to Beta');
      expect(lines.some((l) => l.startsWith('Created in'))).toBe(true);
      expect(items.filter((i) => i.lines.includes('Moved to Beta'))).toHaveLength(1);
    });

    test('moveBack reads Moved back to the board it is logged on', () => {
      const a = owner();
      expect(
        describeEntry(
          { type: 'card.moveBack', moveSeq: 2, moved: { ...moved, places: [place], to: 'b' } },
          null,
          'c1',
          { ...a.board, cards: [cardFixture({ id: 'c1' })] },
          titles,
        ),
      ).toEqual(['Moved back to Alpha']);
    });

    test('a retyped relation reads from the canvas link.rehome naming the card', () => {
      const b = mk('b', 'Beta');
      b.board.cards = [cardFixture({ id: 'c1' })];
      const link = {
        id: 'l1',
        typeId: 'relates-to',
        from: { boardId: 'b', cardId: 'c1' },
        to: { boardId: 'z', cardId: 'z1' },
      };
      const entry = {
        type: 'link.rehome',
        from: { boardId: 'a', seq: 3 },
        add: [link],
        remove: [],
        repoint: [],
        retyped: [{ linkId: 'l1', relationTypeId: 'custom' }],
      } as unknown as Parameters<typeof describeEntry>[0];
      const t = { ...titles, relationType: (_b: string, id: string) => (id === 'custom' ? 'Feeds' : null) };
      expect(describeEntry(entry, null, 'c1', b.board, t)).toEqual(['Relation "Feeds" became a relates-to link']);
      expect(describeEntry(entry, null, 'other', b.board, t)).toEqual([]);
    });
  });
});

describe('brainstorm history', () => {
  const sticky = (id: string, x: number) => cardFixture({ id, laneId: 'ideas', zoneId: null, x, y: 100 });
  const live = () => ({ actor: asPerson, ...ctx(), boardTypes: BUILT_IN_BOARD_TYPES, settle: true });
  const start = (): Board => {
    const made = initBrainstorm(createBoard('bs', 'Brainstorm'), { linked: null });
    if (Array.isArray(made)) throw new Error(made.join());
    return {
      ...made,
      people: [{ id: 'p-dylan', name: 'Dylan', initials: 'DV' }],
      cards: [sticky('a', 100), sticky('b', 400)],
    };
  };
  const step = (b: Board, command: Command) => {
    const r = applyCommand(b, command, live());
    return { r, lines: (id: string) => describeEntry(r.resolved, r.inverse, id, r.board, titles) };
  };

  test('history reads Gathered into <theme> on a gathered sticky', () => {
    const proposed = step(start(), {
      type: 'brainstorm.propose',
      title: 'Onboarding',
      description: 'd',
      cardIds: ['a', 'b'],
    });
    expect(proposed.lines('a')).toEqual(['Proposed in Onboarding']);
    const id = proposed.r.board.brainstorm!.proposals[0]!.id;
    const accepted = step(proposed.r.board, { type: 'brainstorm.accept', proposalId: id, title: 'Sign-up flow' });
    expect(accepted.lines('a')).toEqual(['Gathered into Sign-up flow']);
    const theme = accepted.r.board.cards.find((c) => c.gathered)!;
    const broken = step(accepted.r.board, { type: 'brainstorm.breakOpen', themeId: theme.id });
    expect(broken.lines('b')).toEqual(['Broken out of Sign-up flow']);
    const regathered = step(broken.r.board, broken.r.inverse!);
    expect(regathered.lines('b')).toEqual(['Gathered into Sign-up flow']);
    const withdrawn = step(proposed.r.board, { type: 'brainstorm.withdraw', proposalId: id });
    expect(withdrawn.lines('a')).toEqual(['Put back']);
  });
});
