import { describe, expect, test } from 'vitest';
import { applyCommand, CommandError } from '../commands';
import { createBoard } from '../defaults';
import { asPerson, ctx } from '../testing';
import type { Board } from '../types';
import { validateBoard } from '../validate';
import { BUILT_IN_TEMPLATES } from './builtIn';
import {
  applyTemplate,
  type BoardTemplate,
  outlineText,
  parseBoardTemplate,
  setupFromBoard,
  TEMPLATE_MAX_BYTES,
  templateErrors,
  templateOutline,
} from './model';

const base = (): BoardTemplate => ({
  id: 'tpl-1',
  name: 'Mine',
  description: 'A template',
  boardType: 'main',
  version: 1,
  setup: {
    description: 'Board text',
    statuses: [
      { id: 'todo', name: 'To do', color: '#888888', badge: '○', key: '1', role: 'open' },
      { id: 'done', name: 'Done', color: '#2e9e5b', badge: '✓', key: '2', role: 'done' },
    ],
    doneStatusId: 'done',
    types: [{ id: 'task', name: 'Task', icon: '▶' }],
    fields: [{ id: 'due', name: 'Due', kind: 'date' }],
    relationTypes: [{ id: 'blocks', name: 'Blocks', color: '#d64545', line: 'dashed' }],
    zones: [],
    layout: { headerWidth: 200, contentWidth: 1500 },
    lanes: [
      { id: 'a', title: 'A', height: 240 },
      { id: 'b', title: 'B', height: 240 },
    ],
  },
});

describe('setupFromBoard', () => {
  test('drops content and keeps configuration', () => {
    const b: Board = createBoard('b1', 'B');
    b.description = 'hello';
    b.lanes = [
      {
        id: 'l1',
        title: 'L1',
        height: 240,
        valueCards: [{ id: 'v1', title: 'Goal', target: null, achieved: null }] as never,
      },
    ];
    b.people = [{ id: 'p1', name: 'Ann' }] as never;
    b.agents = [{ id: 'ag', name: 'Bot' }];
    b.access = { admins: ['x'], editors: [], editing: 'everyone' };
    b.widgets = [
      { id: 'w1', laneId: 'l1', kind: 'burnup', valueCardId: 'v1' },
      { id: 'w2', laneId: 'l1', kind: 'statusCounts' },
    ];
    const s = setupFromBoard(b);
    expect(s.lanes).toEqual([{ id: 'l1', title: 'L1', height: 240 }]);
    expect(s.widgets).toEqual([{ id: 'w2', laneId: 'l1', kind: 'statusCounts' }]);
    expect(s.description).toBe('hello');
    for (const k of ['cards', 'relations', 'people', 'agents', 'access', 'views']) expect(k in s).toBe(false);
    s.statuses[0]!.name = 'changed';
    expect(b.statuses[0]!.name).not.toBe('changed');
  });
});

describe('applyTemplate', () => {
  test('overlays the setup and records the template', () => {
    const t = base();
    const b = applyTemplate(createBoard('b1', 'B'), t);
    expect(b.lanes.map((l) => l.title)).toEqual(['A', 'B']);
    expect(b.lanes.every((l) => l.valueCards.length === 0)).toBe(true);
    expect(b.template).toEqual({ id: t.id, version: t.version, name: t.name });
    expect(b.description).toBe('Board text');
    expect(validateBoard(b)).toEqual([]);
  });
  test('is pure', () => {
    const src = createBoard('b1', 'B');
    const before = structuredClone(src);
    applyTemplate(src, base());
    expect(src).toEqual(before);
  });
  test('round trips through setupFromBoard', () => {
    const t = base();
    expect(setupFromBoard(applyTemplate(createBoard('b', 'B'), t))).toEqual(t.setup);
  });
});

describe('layout', () => {
  test('is copied from the board and applied to a new one', () => {
    const b = createBoard('b1', 'B');
    b.layout = { headerWidth: 123, contentWidth: 2000 };
    expect(setupFromBoard(b).layout).toEqual({ headerWidth: 123, contentWidth: 2000 });
    const t = { ...base(), setup: { ...base().setup, layout: { headerWidth: 123, contentWidth: 2000 } } };
    expect(applyTemplate(createBoard('n', 'N'), t).layout).toEqual({ headerWidth: 123, contentWidth: 2000 });
  });
  test('a template stored without one parses and keeps the new board default layout', () => {
    const { layout: _l, ...setup } = base().setup;
    const stored = parseBoardTemplate(JSON.parse(JSON.stringify({ ...base(), setup })));
    const fresh = createBoard('n', 'N');
    expect(applyTemplate(fresh, stored).layout).toEqual(fresh.layout);
  });
});

describe('templateErrors', () => {
  const builtIn = BUILT_IN_TEMPLATES[0]!;
  test('a good template has none', () => expect(templateErrors(base(), [])).toEqual([]));
  test('name rules', () => {
    expect(templateErrors({ ...base(), name: '  ' }, [])).not.toEqual([]);
    expect(templateErrors({ ...base(), name: 'x'.repeat(81) }, [])).not.toEqual([]);
  });
  test('name clash ignores case and spacing', () => {
    const e = templateErrors({ ...base(), name: ' act & respond ' }, [builtIn]);
    expect(e.join()).toContain('already exists');
  });
  test('builtin- ids are reserved', () => {
    expect(templateErrors({ ...base(), id: 'builtin-x' }, [])).not.toEqual([]);
    expect(templateErrors({ ...base(), id: 'builtin-x', builtIn: true }, [])).toEqual([]);
  });
  test('bad board type, description length', () => {
    expect(templateErrors({ ...base(), boardType: 'story-map' as never }, [])).not.toEqual([]);
    expect(templateErrors({ ...base(), description: 'x'.repeat(2001) }, [])).not.toEqual([]);
  });
  test('setup that builds an invalid board', () => {
    const t = base();
    t.setup.statuses = [];
    expect(templateErrors(t, []).length).toBeGreaterThan(0);
  });
  test('setup over 256 KB', () => {
    const t = base();
    t.setup.zones = [{ id: 'z', name: 'Z', x: 0, width: 100, image: 'x'.repeat(300 * 1024) }];
    expect(TEMPLATE_MAX_BYTES).toBe(256 * 1024);
    expect(templateErrors(t, []).join()).toContain('256 KB');
  });
});

describe('parseBoardTemplate', () => {
  test('throws on a bad shape, naming what', () => {
    expect(() => parseBoardTemplate({}, 'row 3')).toThrow(/row 3/);
    expect(() => parseBoardTemplate(null)).toThrow();
  });
  test('round trips JSON', () => {
    const t = base();
    expect(parseBoardTemplate(JSON.parse(JSON.stringify(t)))).toEqual(t);
  });
});

describe('templateOutline', () => {
  test('lists lane and type names', () => {
    expect(templateOutline(base())).toEqual({ lanes: ['A', 'B'], types: ['Task'] });
  });
});

describe('Board.template', () => {
  test('validateBoard refuses a malformed one and accepts a good one', () => {
    const b = createBoard('b', 'B');
    (b as { template: unknown }).template = { id: 1 };
    expect(validateBoard(b).join()).toContain('template');
    b.template = { id: 't', version: 1, name: 'N' };
    expect(validateBoard(b)).toEqual([]);
  });
  test('config.update refuses template', () => {
    const b = createBoard('b', 'B');
    expect(() =>
      applyCommand(
        b,
        { type: 'config.update', patch: { template: { id: 't', version: 1, name: 'N' } } as never },
        {
          actor: asPerson,
          ...ctx(0),
        },
      ),
    ).toThrow(CommandError);
  });
});

describe('outlineText', () => {
  test('joins lanes and types, omitting an empty part', () => {
    expect(outlineText({ lanes: ['A', 'B'], types: ['X', 'Y'] })).toBe('Lanes: A, B · Types: X, Y');
    expect(outlineText({ lanes: ['A'], types: [] })).toBe('Lanes: A');
    expect(outlineText({ lanes: [], types: ['X'] })).toBe('Types: X');
    expect(outlineText({ lanes: [], types: [] })).toBe('');
  });
});
