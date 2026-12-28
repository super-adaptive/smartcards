import { describe, expect, test } from 'vitest';
import { createBoard } from './defaults';
import { MIN_LANE_H } from './layout';
import { initStoryMap } from './storyMap';
import { asAgentFor, asAgentSelf, cardFixture, makeBoard } from './testing';
import { validateBoard } from './validate';

describe('validateBoard', () => {
  test('default board is valid', () => expect(validateBoard(makeBoard())).toEqual([]));

  test('board with cards, relations and agent stamps is valid', () => {
    const b = makeBoard();
    b.cards.push(
      cardFixture({ owner: { kind: 'agent', id: 'a-bot' }, typeId: 'risk' }),
      cardFixture({ id: 'c2', createdBy: { by: asAgentFor, at: 'x' } }),
      cardFixture({ id: 'c3', createdBy: { by: asAgentSelf, at: 'x' } }),
    );
    b.relations.push({ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' });
    expect(validateBoard(b)).toEqual([]);
  });

  test('type must be a board type id other than main', () => {
    const b = makeBoard();
    expect(validateBoard(b)).toEqual([]);
    for (const bad of ['main', 'Bad', 7]) {
      b.type = bad as string;
      expect(validateBoard(b)).toEqual(['type must be a board type id other than "main"']);
    }
    b.type = 'test-strip';
    expect(validateBoard(b)).toEqual([]);
  });

  test('canvasId must be a valid canvas id when present', () => {
    const b = makeBoard();
    expect(validateBoard(b)).toEqual([]);
    b.canvasId = 'Ops';
    expect(validateBoard(b)).toHaveLength(1);
    b.canvasId = 'ops';
    expect(validateBoard(b)).toEqual([]);
  });

  test('rejects check-in ids that are not file-name safe', () => {
    const b = makeBoard();
    b.activeCheckIn = { id: '../x', startedAt: 'x', startedBy: asAgentSelf, baseline: { kind: 'lastCheckIn' } };
    b.lastCheckIn = { id: 'a/b', endedAt: 'x' };
    const errors = validateBoard(b);
    expect(errors).toContain('activeCheckIn: id must be file-name safe');
    expect(errors).toContain('lastCheckIn: id must be file-name safe');
  });

  test('rejects card with unknown status', () => {
    const b = makeBoard();
    b.cards.push({ ...cardFixture(), statusId: 'nope' });
    expect(validateBoard(b)).toContain('card c1: unknown status "nope"');
  });

  test('rejects done status without role done', () => {
    const b = makeBoard();
    b.doneStatusId = 'blocked';
    expect(validateBoard(b)).toContain('doneStatusId "blocked" must have role "done"');
  });

  test('rejects unknown doneStatusId', () => {
    const b = makeBoard();
    b.doneStatusId = 'gone';
    expect(validateBoard(b)).toContain('doneStatusId "gone" is not a known status');
  });

  test('rejects duplicate status keys and bad colours', () => {
    const b = makeBoard();
    b.statuses[1] = { ...b.statuses[1]!, key: '1', color: 'red' };
    expect(validateBoard(b)).toEqual(
      expect.arrayContaining(['duplicate status key "1"', 'status in-progress: color must be #rrggbb']),
    );
  });

  test('rejects a blank or non-string relation type inverse; absent is fine', () => {
    const b = makeBoard();
    expect(validateBoard(b).filter((e) => e.includes('inverse'))).toEqual([]);
    const t = b.relationTypes[0] as (typeof b.relationTypes)[number];
    b.relationTypes[0] = { ...t, inverse: '   ' };
    expect(validateBoard(b)).toContain(`relation type ${t.id}: inverse must be a non-blank string`);
    b.relationTypes[0] = { ...t, inverse: 5 as unknown as string };
    expect(validateBoard(b)).toContain(`relation type ${t.id}: inverse must be a non-blank string`);
  });

  test('checks the blocking flags of relation types and statuses (chain-modes design 3.3)', () => {
    const b = makeBoard();
    expect(validateBoard(b)).toEqual([]);
    const t = b.relationTypes[2]!;
    b.relationTypes[2] = { ...t, dependency: 'from-depends', blocking: true };
    expect(validateBoard(b)).toEqual([]);
    b.relationTypes[2] = { ...t, dependency: 'sideways' as never };
    expect(validateBoard(b)).toContain(
      `relation type ${t.id}: dependency must be one of to-depends, from-depends, none`,
    );
    b.relationTypes[2] = { ...t, blocking: 'yes' as never };
    expect(validateBoard(b)).toContain(`relation type ${t.id}: blocking must be true or false`);
    b.relationTypes[2] = { ...t, blocking: true };
    expect(validateBoard(b)).toContain(`relation type ${t.id}: a blocking type needs a dependency direction`);
    b.relationTypes[2] = t;
    b.relationTypes[0] = { ...b.relationTypes[0]!, dependency: 'none' };
    expect(validateBoard(b)).toContain('relation type blocks: a blocking type needs a dependency direction');
    b.relationTypes[0] = { ...b.relationTypes[0]!, blocking: false };
    expect(validateBoard(b)).toEqual([]);
    b.statuses[0] = { ...b.statuses[0]!, blocking: 1 as never };
    expect(validateBoard(b)).toContain('status not-started: blocking must be true or false');
  });

  test('rejects multi-character status keys', () => {
    const b = makeBoard();
    b.statuses[0] = { ...b.statuses[0]!, key: '12' };
    expect(validateBoard(b)).toContain('status not-started: key must be a single character');
  });

  test('rejects duplicate ids per collection', () => {
    const b = makeBoard();
    b.cards.push(cardFixture(), cardFixture());
    b.lanes.push({ ...b.lanes[0]! });
    expect(validateBoard(b)).toEqual(expect.arrayContaining(['duplicate card id "c1"', 'duplicate lane id "lane-a"']));
  });

  test('rejects relation to missing card and self-relation', () => {
    const b = makeBoard();
    b.cards.push(cardFixture());
    b.relations.push({ id: 'r1', typeId: 'blocks', from: 'c1', to: 'ghost' });
    b.relations.push({ id: 'r2', typeId: 'needs', from: 'c1', to: 'c1' });
    const errors = validateBoard(b);
    expect(errors).toContain('relation r1: unknown card "ghost"');
    expect(errors).toContain('relation r2: cannot relate card "c1" to itself');
  });

  test('rejects duplicate relation for the same type, from and to', () => {
    const b = makeBoard();
    b.cards.push(cardFixture(), cardFixture({ id: 'c2' }));
    b.relations.push({ id: 'r1', typeId: 'blocks', from: 'c1', to: 'c2' });
    b.relations.push({ id: 'r2', typeId: 'blocks', from: 'c1', to: 'c2' });
    expect(validateBoard(b)).toContain('relation r2: duplicates relation r1');
  });

  test('rejects references to unknown lane, zone, type, owner and requester', () => {
    const b = makeBoard();
    b.cards.push(
      cardFixture({
        laneId: 'no-lane',
        zoneId: 'no-zone',
        typeId: 'no-type',
        owner: { kind: 'person', id: 'no-person' },
        createdBy: {
          by: { kind: 'agent', agentId: 'a-bot', initiative: 'request', onBehalfOf: 'no-requester' },
          at: 'x',
        },
      }),
    );
    b.relations.push({ id: 'r1', typeId: 'no-rel', from: 'c1', to: 'c1' });
    expect(validateBoard(b)).toEqual(
      expect.arrayContaining([
        'card c1: unknown lane "no-lane"',
        'card c1: unknown zone "no-zone"',
        'card c1: unknown type "no-type"',
        'card c1: unknown owner person "no-person"',
        'card c1: unknown onBehalfOf person "no-requester"',
        'relation r1: unknown relation type "no-rel"',
      ]),
    );
  });

  test('rejects unknown actors in stamps and notes', () => {
    const b = makeBoard();
    b.cards.push(
      cardFixture({
        createdBy: { by: { kind: 'agent', agentId: 'ghost', initiative: 'self' }, at: 'x' },
        notes: [{ id: 'n1', text: 't', by: { kind: 'person', personId: 'ghost' }, at: 'x' }],
      }),
    );
    expect(validateBoard(b)).toEqual(
      expect.arrayContaining(['card c1: unknown agent "ghost"', 'card c1 note n1: unknown person "ghost"']),
    );
  });

  describe('value checks', () => {
    const withCard = (o: Record<string, unknown>) => {
      const b = makeBoard();
      b.fields = [{ id: 'f1', name: 'F', kind: 'text' }];
      b.cards.push({ ...cardFixture(), ...o } as ReturnType<typeof cardFixture>);
      return b;
    };
    const cases: [string, Record<string, unknown>, string][] = [
      ['empty title', { title: '  ' }, 'card c1: title must be a non-empty string'],
      ['non-string title', { title: 5 }, 'card c1: title must be a non-empty string'],
      ['bad priority', { priority: 5 }, 'card c1: priority must be 1, 2, 3, 4 or null'],
      ['NaN x', { x: Number.NaN }, 'card c1: x must be a finite number'],
      ['string y', { y: '3' }, 'card c1: y must be a finite number'],
      ['numeric link', { link: 4 }, 'card c1: link must be a string or null'],
      ['null description', { description: null }, 'card c1: description must be a string'],
      ['unknown field key', { fields: { zz: 'x' } }, 'card c1: unknown field "zz"'],
      ['bad field value', { fields: { f1: true } }, 'card c1: field "f1" must be a string, number or null'],
    ];
    for (const [name, override, message] of cases) {
      test(`rejects ${name}`, () => expect(validateBoard(withCard(override))).toContain(message));
    }

    test('rejects non-http(s) links on cards and link-kind fields', () => {
      const withLinkField = (o: Record<string, unknown>) => {
        const b = withCard(o);
        b.fields.push({ id: 'fl', name: 'L', kind: 'link' });
        return b;
      };
      for (const bad of [
        'javascript:alert(1)',
        'data:text/html,x',
        '/relative/path',
        'ftp://example.com',
        'nonsense',
      ]) {
        expect(validateBoard(withLinkField({ link: bad }))).toContain('card c1: link must be an http(s) URL');
        expect(validateBoard(withLinkField({ fields: { fl: bad } }))).toContain(
          'card c1: field "fl" must be an http(s) URL',
        );
      }
      expect(validateBoard(withLinkField({ link: 'https://example.com', fields: { fl: 'http://a.b/c?d=1' } }))).toEqual(
        [],
      );
      expect(validateBoard(withLinkField({ link: null, fields: { fl: null } }))).toEqual([]);
      expect(validateBoard(withCard({ fields: { f1: 'javascript:x' } }))).toEqual([]); // text field: free text
    });

    test('accepts null priority, null link and null/number/string field values', () => {
      expect(validateBoard(withCard({ priority: 4, fields: { f1: null } }))).toEqual([]);
      expect(validateBoard(withCard({ fields: { f1: 3 } }))).toEqual([]);
    });

    test('rejects bad lane height and titles', () => {
      const b = makeBoard();
      b.lanes[0]!.height = MIN_LANE_H - 1;
      b.lanes[1]!.title = '';
      b.lanes[1]!.height = Number.POSITIVE_INFINITY;
      expect(validateBoard(b)).toEqual([
        `lane lane-a: height must be a finite number of at least ${MIN_LANE_H}`,
        'lane lane-b: title must be a non-empty string',
        `lane lane-b: height must be a finite number of at least ${MIN_LANE_H}`,
      ]);
      b.lanes[0]!.height = MIN_LANE_H;
      b.lanes[1]!.title = 'B';
      b.lanes[1]!.height = 300;
      expect(validateBoard(b)).toEqual([]);
    });

    test('rejects bad value cards', () => {
      const b = makeBoard();
      b.lanes[0]!.valueCards = [
        { id: 'v1', title: '', target: null, achieved: null },
        { id: 'v2', title: 'G', target: { current: Number.NaN, target: 3, unit: 'x' }, achieved: null },
        { id: 'v3', title: 'G', target: { current: 1, target: 3, unit: 4 as unknown as string }, achieved: null },
        { id: 'v4', title: 'G', target: { current: 1, target: 3, unit: 'x' }, achieved: null },
      ];
      const target = 'target must have finite current and target numbers and a unit string';
      expect(validateBoard(b)).toEqual([
        'lane lane-a value card v1: title must be a non-empty string',
        `lane lane-a value card v2: ${target}`,
        `lane lane-a value card v3: ${target}`,
      ]);
    });
  });

  describe('columns', () => {
    const withZone = (o: Record<string, unknown>) => {
      const b = makeBoard();
      b.zones = [{ id: 'z1', name: 'Team A', x: 0, width: 400, ...o } as (typeof b.zones)[number]];
      return validateBoard(b);
    };
    test('a column with an icon, tint and description is valid', () => {
      expect(withZone({ icon: 'Users', color: 'blue', description: 'Payments team' })).toEqual([]);
    });
    test('a small png logo is valid', () => {
      expect(withZone({ image: 'data:image/png;base64,iVBORw0KGgo=' })).toEqual([]);
    });
    const cases: [string, Record<string, unknown>, string][] = [
      ['unknown icon', { icon: 'NotAnIcon' }, 'zone z1: unknown icon "NotAnIcon"'],
      [
        'svg image',
        { image: 'data:image/svg+xml;base64,PHN2Zz4=' },
        'zone z1: image must be a png, jpeg or webp data URL of at most 49152 characters',
      ],
      [
        'script url',
        { image: 'javascript:alert(1)' },
        'zone z1: image must be a png, jpeg or webp data URL of at most 49152 characters',
      ],
      [
        'oversize image',
        { image: `data:image/png;base64,${'A'.repeat(49200)}` },
        'zone z1: image must be a png, jpeg or webp data URL of at most 49152 characters',
      ],
      [
        'icon and image',
        { icon: 'Users', image: 'data:image/png;base64,iVBORw0KGgo=' },
        'zone z1: has both an icon and an image',
      ],
      ['unknown colour', { color: 'red' }, 'zone z1: unknown color "red"'],
      ['non-string description', { description: 5 }, 'zone z1: description must be a string'],
      ['empty name', { name: ' ' }, 'zone z1: name must be a non-empty string'],
      ['zero width', { width: 0 }, 'zone z1: x must be a finite number and width above 0'],
    ];
    test.each(cases)('%s', (_label, o, error) => {
      expect(withZone(o)).toEqual([error]);
    });
  });
});

describe('validateBoard type data', () => {
  test('rejects malformed type data', () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'c9', typeData: { risk: { data: 1 } } as never }));
    expect(validateBoard(b).join(';')).toMatch(/card c9: typeData "risk"/);
  });

  test('a board without typeData validates', () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'c9' }));
    expect(validateBoard(b)).toEqual([]);
  });

  test('accepts well-formed type data of any content', () => {
    const b = makeBoard();
    b.cards.push(cardFixture({ id: 'c9', typeData: { risk: { v: '1', data: { likelihood: 99 } } } }));
    expect(validateBoard(b)).toEqual([]);
  });
});

describe('validateBoard incomingLinks', () => {
  test('accepts open, editor and admin and refuses anything else', () => {
    for (const value of ['open', 'editor', 'admin'] as const) {
      expect(validateBoard({ ...makeBoard(), incomingLinks: value })).toEqual([]);
    }
    expect(validateBoard(makeBoard())).toEqual([]);
    for (const value of ['any', '', null, 3]) {
      const board = { ...makeBoard(), incomingLinks: value } as never;
      expect(validateBoard(board).join('; ')).toMatch(/incomingLinks must be one of open, editor, admin/);
    }
  });
});

describe('validateBoard story map', () => {
  const map = () => {
    const made = initStoryMap(createBoard('map', 'Map'), { linked: makeBoard() });
    if (Array.isArray(made)) throw new Error(made.join('; '));
    return made;
  };
  const withColumn = () => {
    const b = map();
    b.zones = [{ id: 'z1', name: 'One', x: 0, width: 240 }];
    b.storyMap!.columns = { z1: 'lane-a' };
    return b;
  };

  test('storyMap is present exactly on story-map boards and well shaped', () => {
    expect(validateBoard(map())).toEqual([]);
    expect(validateBoard(withColumn())).toEqual([]);

    const missing = map();
    delete missing.storyMap;
    expect(validateBoard(missing)).toEqual(['a "story-map" board needs its story map']);
    const stray = { ...makeBoard(), storyMap: map().storyMap };
    expect(validateBoard(stray)).toEqual(['only a story map has a story map']);

    const own = map();
    own.storyMap!.mainBoardId = own.id;
    expect(validateBoard(own).join()).toContain('mainBoardId');
    const bad = map();
    bad.storyMap!.mainBoardId = 'Not An Id';
    expect(validateBoard(bad).join()).toContain('mainBoardId');

    const unlinked = withColumn();
    unlinked.storyMap!.columns = {};
    expect(validateBoard(unlinked)).toEqual(['column "z1" has no main board lane']);
    const ghost = withColumn();
    ghost.storyMap!.columns.nope = 'lane-a';
    expect(validateBoard(ghost)).toEqual(['story map link names column "nope", which is not on this board']);
    const notString = withColumn();
    (notString.storyMap!.columns as Record<string, unknown>).z1 = 4;
    expect(validateBoard(notString).join()).toContain('column "z1"');
    for (const slice of [-1, 1.5, 501, '2']) {
      const s = map();
      (s.storyMap as { slice: unknown }).slice = slice;
      expect(validateBoard(s).join(), String(slice)).toContain('slice');
    }
    const edge = map();
    edge.storyMap!.slice = 500;
    expect(validateBoard(edge)).toEqual([]);
  });
});
