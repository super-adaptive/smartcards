import { describe, expect, test } from 'vitest';
import {
  applyCanvasCommand,
  type CanvasApplyContext,
  type CanvasCommand,
  type CanvasDoc,
  createCanvasDoc,
  validateCanvasDoc,
} from './canvas';
import { CommandError } from './commands';
import { EMPTY_FILTER } from './defaults';
import { MAX_FILTER_IDS } from './filters';
import { asAgentSelf, asPerson } from './testing';
import type { Command, Id, SavedView } from './types';
import {
  BOARD_TILE_LEVEL,
  checkNewBoardWrite,
  checkTargetExists,
  cleanLevel,
  legacyView,
  legacyViewId,
  levelErrors,
  levelNumber,
  MAX_LEVEL_DEPTH,
  MAX_SHARED_VIEWS,
  MAX_VIEW_NAME,
  MIGRATED_ID_MESSAGE,
  sameLegacyView,
  splitViews,
  unavailableReason,
  VIEW_MAX_ZOOM,
  VIEW_MIN_ZOOM,
  type View,
  type ViewLevel,
  type ViewScope,
  type ViewTarget,
  viewAvailable,
  viewErrors,
  viewShapeErrors,
  viewWorld,
} from './views';

const now = '2026-11-07T10:00:00.000Z';
const LANES: Record<Id, Id[]> = { b1: ['lane-a', 'lane-b'], b2: ['lane-c'] };

/** A context with boards b1 and b2 on the canvas, and `newId` handing out `ids` in order. */
const ctx = (over: Partial<CanvasApplyContext> = {}, ids = ['n1', 'n2', 'n3']): CanvasApplyContext => {
  const queue = [...ids];
  return {
    actor: asPerson,
    now,
    boardCount: 2,
    boards: [
      { id: 'b1', width: 1000, height: 600 },
      { id: 'b2', width: 1000, height: 600 },
    ],
    lanesOf: (boardId) => (Object.hasOwn(LANES, boardId) ? (LANES[boardId] ?? null) : null),
    newId: () => {
      const id = queue.shift();
      if (!id) throw new Error('no more ids');
      return id;
    },
    ...over,
  };
};

const AREA = { title: 'Payments', x: 0, y: 0, width: 2000, height: 1200 };
const base = (): CanvasDoc => {
  const doc: CanvasDoc = createCanvasDoc('ops', 'Ops', '', null);
  doc.areas.push({ id: 'ar', ...AREA });
  return doc;
};

const STAMP = { by: asAgentSelf, at: '2026-11-01T08:00:00.000Z' };
const view = (over: Partial<View> = {}): View => ({
  id: 'v1',
  name: 'Payments',
  target: { kind: 'area', id: 'ar' },
  filter: null,
  scope: { kind: 'canvas' },
  createdBy: STAMP,
  ...over,
});
const withViews = (...views: View[]): CanvasDoc => ({ ...base(), views });

const run = (doc: CanvasDoc, command: CanvasCommand, c: CanvasApplyContext = ctx()) =>
  applyCanvasCommand(doc, command, c);

function codeOf(fn: () => unknown): { code: string; message: string } {
  try {
    fn();
  } catch (e) {
    if (e instanceof CommandError) return { code: e.code, message: e.message };
    throw e;
  }
  throw new Error('expected a CommandError');
}

const add = (v: Partial<View> & { id?: Id }): CanvasCommand =>
  ({
    type: 'view.add',
    view: { name: 'V', target: { kind: 'board', id: 'b1' }, scope: { kind: 'canvas' }, ...v },
  }) as CanvasCommand;

describe('viewErrors', () => {
  test('a doc without views, and one with good ones, has no errors', () => {
    expect(viewErrors(base())).toEqual([]);
    const good = withViews(
      view(),
      view({ id: 'v.2', target: { kind: 'viewport', x: -10.5, y: 2_000_000, zoom: VIEW_MIN_ZOOM } }),
      view({ id: 'v-3', target: { kind: 'board', id: 'b1', zoom: 'far' }, scope: { kind: 'board', boardId: 'b1' } }),
      view({
        id: 'v_4',
        target: { kind: 'lane', boardId: 'b1', laneId: 'lane-a' },
        scope: { kind: 'area', areaId: 'ar' },
      }),
      view({
        id: 'v5',
        name: 'x'.repeat(MAX_VIEW_NAME),
        target: { kind: 'viewport', x: 0, y: 0, zoom: VIEW_MAX_ZOOM },
        filter: { board: { boardId: 'b1', state: EMPTY_FILTER } },
        scope: { kind: 'canvas' },
      }),
    );
    expect(viewErrors(good)).toEqual([]);
    expect(validateCanvasDoc(good)).toEqual([]);
  });

  test('viewErrors refuses bad ids, a duplicate id, a 201st view, an empty or 81-character name, every malformed target and scope kind, a zoom outside 0.05–2, and a filter list of 501 ids', () => {
    const bad = (v: unknown) => viewErrors({ ...base(), views: [v as View] });
    expect(viewErrors({ ...base(), views: 'nope' as unknown as View[] })).not.toEqual([]);
    for (const id of ['', 'a b', 'x'.repeat(129), 'ä', 7])
      expect(bad(view({ id: id as Id })), String(id)).not.toEqual([]);
    expect(bad(view({ id: 'x'.repeat(128) }))).toEqual([]);
    expect(viewErrors(withViews(view(), view()))).toEqual(['view v1: duplicate id']);
    const many = Array.from({ length: MAX_SHARED_VIEWS + 1 }, (_, i) => view({ id: `v${i}` }));
    expect(viewErrors(withViews(...many.slice(0, MAX_SHARED_VIEWS)))).toEqual([]);
    expect(viewErrors(withViews(...many))).toContain('a canvas holds at most 200 shared views');
    for (const name of ['', '   ', 'x'.repeat(MAX_VIEW_NAME + 1), 3]) {
      expect(bad(view({ name: name as string })), String(name)).not.toEqual([]);
    }
    const targets: unknown[] = [
      null,
      'board',
      { kind: 'nope' },
      { kind: 'constructor' },
      { kind: 'viewport', x: 0, y: 0 },
      { kind: 'viewport', x: Number.NaN, y: 0, zoom: 1 },
      { kind: 'viewport', x: 0, y: Number.POSITIVE_INFINITY, zoom: 1 },
      { kind: 'viewport', x: 2_000_001, y: 0, zoom: 1 },
      { kind: 'viewport', x: 0, y: 0, zoom: 0.04 },
      { kind: 'viewport', x: 0, y: 0, zoom: 2.01 },
      { kind: 'viewport', x: '0', y: 0, zoom: 1 },
      { kind: 'board' },
      { kind: 'board', id: '' },
      { kind: 'board', id: 'b1', zoom: 'near' },
      { kind: 'area', id: 3 },
      { kind: 'lane', boardId: 'b1' },
      { kind: 'lane', laneId: 'lane-a' },
    ];
    for (const target of targets)
      expect(bad(view({ target: target as ViewTarget })), JSON.stringify(target)).not.toEqual([]);
    const scopes: unknown[] = [
      undefined,
      null,
      { kind: 'nope' },
      { kind: 'constructor' },
      { kind: 'board' },
      { kind: 'board', boardId: 1 },
      { kind: 'area', areaId: '' },
    ];
    for (const scope of scopes) expect(bad(view({ scope: scope as ViewScope })), JSON.stringify(scope)).not.toEqual([]);
    const filters: unknown[] = [
      'all',
      [],
      { board: { boardId: 'b1' } },
      { board: { state: EMPTY_FILTER } },
      { board: { boardId: 'b1', state: { ...EMPTY_FILTER, mode: 'blur' } } },
      {
        board: {
          boardId: 'b1',
          state: { ...EMPTY_FILTER, laneIds: Array.from({ length: MAX_FILTER_IDS + 1 }, (_, i) => `l${i}`) },
        },
      },
      { cluster: { mode: 'dim' } },
      { other: true },
    ];
    for (const filter of filters)
      expect(bad(view({ filter: filter as View['filter'] })), JSON.stringify(filter)).not.toEqual([]);
    for (const createdBy of [null, undefined, { at: now }, { by: asPerson }]) {
      expect(bad(view({ createdBy: createdBy as unknown as View['createdBy'] }))).not.toEqual([]);
    }
  });

  test('viewShapeErrors checks name, target and filter only', () => {
    expect(
      viewShapeErrors({ name: ' Mine ', target: { kind: 'viewport', x: 1, y: 2, zoom: 1 }, filter: null }),
    ).toEqual([]);
    expect(viewShapeErrors({ name: '', target: { kind: 'nope' } as unknown as ViewTarget, filter: null })).toHaveLength(
      2,
    );
  });
});

describe('view.add', () => {
  test('view.add appends a view with createdBy from the actor, and its inverse removes it', () => {
    const before = withViews(view());
    const r = run(before, add({ name: '  Board one  ', scope: { kind: 'board', boardId: 'b1' } }));
    const added: View = {
      id: 'n1',
      name: 'Board one',
      target: { kind: 'board', id: 'b1' },
      filter: null,
      scope: { kind: 'board', boardId: 'b1' },
      createdBy: { by: asPerson, at: now },
    };
    expect(r.doc.views).toEqual([view(), added]);
    expect(r.resolved).toEqual({ type: 'view.add', view: added });
    expect(r.inverse).toEqual({ type: 'view.remove', viewId: 'n1', scope: { kind: 'board', boardId: 'b1' } });
    expect(run(r.doc, r.inverse!).doc).toEqual(before);
  });

  test('view.add keeps a given id and every target kind', () => {
    const targets: ViewTarget[] = [
      { kind: 'viewport', x: 10, y: -20, zoom: 0.5 },
      { kind: 'board', id: 'b2', zoom: 'close' },
      { kind: 'area', id: 'ar' },
      { kind: 'lane', boardId: 'b1', laneId: 'lane-b' },
    ];
    let doc = base();
    for (const [i, target] of targets.entries()) doc = run(doc, add({ id: `t${i}`, target })).doc;
    expect(doc.views.map((v) => [v.id, v.target])).toEqual(targets.map((t, i) => [`t${i}`, t]));
  });

  test('a stored view of the retired cluster scope still validates, for the migration; no write makes one', () => {
    const legacy = view({ scope: { kind: 'cluster' } as unknown as ViewScope });
    expect(viewErrors(withViews(legacy))).toEqual([]);
    expect(codeOf(() => run(base(), add({ scope: { kind: 'cluster' } as unknown as ViewScope })))).toEqual({
      code: 'invalid',
      message: 'view scope: kind must be canvas, area or board',
    });
    // The migration removes it by the scope it has.
    const removed = run(withViews(legacy), { type: 'view.remove', viewId: 'v1', scope: legacy.scope });
    expect(removed.doc.views).toEqual([]);
  });

  test('view.add refuses an existing id, a target or scope that does not exist (area, lane, board), each with the phrase', () => {
    const doc = withViews(view());
    const cases: [CanvasCommand, string, string][] = [
      [add({ id: 'v1' }), 'conflict', 'view "v1" already exists'],
      [add({ target: { kind: 'area', id: 'gone' } }), 'not_found', 'view target: area "gone" is not on canvas "ops"'],
      [
        add({ target: { kind: 'lane', boardId: 'b1', laneId: 'lane-c' } }),
        'not_found',
        'view target: lane "lane-c" is not on board "b1"',
      ],
      [
        add({ target: { kind: 'lane', boardId: 'b9', laneId: 'lane-a' } }),
        'not_found',
        'view target: board "b9" is not on canvas "ops"',
      ],
      [add({ target: { kind: 'board', id: 'b9' } }), 'not_found', 'view target: board "b9" is not on canvas "ops"'],
      [add({ scope: { kind: 'board', boardId: 'b9' } }), 'not_found', 'view scope: board "b9" is not on canvas "ops"'],
      [add({ scope: { kind: 'area', areaId: 'gone' } }), 'not_found', 'view scope: area "gone" is not on canvas "ops"'],
    ];
    for (const [command, code, message] of cases) expect(codeOf(() => run(doc, command))).toEqual({ code, message });
  });

  test('view.add refuses a 201st view, a bad shape and a createdBy outside an undo', () => {
    const full = withViews(...Array.from({ length: MAX_SHARED_VIEWS }, (_, i) => view({ id: `v${i}` })));
    expect(codeOf(() => run(full, add({})))).toEqual({
      code: 'invalid',
      message: 'a canvas holds at most 200 shared views',
    });
    expect(codeOf(() => run(base(), add({ name: '' }))).code).toBe('invalid');
    expect(codeOf(() => run(base(), add({ target: { kind: 'nope' } as unknown as ViewTarget }))).code).toBe('invalid');
    expect(codeOf(() => run(base(), add({ scope: { kind: 'nope' } as unknown as ViewScope }))).code).toBe('invalid');
    expect(codeOf(() => run(base(), { type: 'view.add', view: null } as unknown as CanvasCommand)).code).toBe(
      'invalid',
    );
  });

  test('createdBy is restored only by the undo of a logged removal, and only as the view was removed', () => {
    const refused = (id: string) => ({
      code: 'invalid',
      message: `createdBy may be sent only by the undo of a removal of view "${id}"`,
    });
    const removed = view({ id: 'r1', scope: { kind: 'board', boardId: 'b1' } });
    // The canvas log removed r1 once, as made by STAMP; its inverse is the whole view.
    const removedViews = (viewId: Id) => (viewId === 'r1' ? [removed] : []);
    const resend = (over: Partial<View> = {}) => ({ type: 'view.add', view: { ...removed, ...over } }) as CanvasCommand;
    const undo = ctx({ undo: true, removedViews });
    const restored = run(base(), resend(), undo);
    expect(restored.doc.views).toEqual([removed]);
    expect(restored.resolved).toEqual({ type: 'view.add', view: removed });
    // Key order doesn't matter; the logged view is what is stored.
    const reordered = {
      at: STAMP.at,
      by: { initiative: 'self', agentId: 'a-bot', kind: 'agent' },
    } as View['createdBy'];
    const again = run(base(), resend({ createdBy: reordered }), undo);
    expect(JSON.stringify(again.doc.views[0])).toBe(JSON.stringify(removed));

    // Without undo, without a log, or for an id never removed: refused.
    expect(codeOf(() => run(base(), resend(), ctx({ removedViews })))).toEqual(refused('r1'));
    expect(codeOf(() => run(base(), resend(), ctx({ undo: true })))).toEqual(refused('r1'));
    expect(codeOf(() => run(base(), resend({ id: 'n9' }), undo))).toEqual(refused('n9'));
    // The removed view's id and stamp with anything else changed is someone else's content under its author's name.
    const changed: Partial<View>[] = [
      { scope: { kind: 'canvas' } },
      { scope: { kind: 'board', boardId: 'b2' } },
      { name: 'Mine now' },
      { target: { kind: 'board', id: 'b2' } },
      { filter: { board: { boardId: 'b2', state: EMPTY_FILTER } } },
      { createdBy: { by: asPerson, at: STAMP.at } },
      { createdBy: { by: STAMP.by, at: now } },
      {
        createdBy: {
          by: { kind: 'agent', agentId: 'a-bot', initiative: 'request', onBehalfOf: 'p-dylan' },
          at: STAMP.at,
        },
      },
    ];
    for (const over of changed) {
      expect(
        codeOf(() => run(base(), resend(over), undo)),
        JSON.stringify(over),
      ).toEqual(refused('r1'));
    }
    // Without an id there is no removal to match.
    expect(codeOf(() => run(base(), add({ createdBy: STAMP }), undo)).code).toBe('invalid');
  });
});

describe('only known fields are stored', () => {
  const junk = { junk: { deep: 'x'.repeat(100) } };
  const targets: [unknown, ViewTarget][] = [
    [
      { kind: 'viewport', x: 1, y: 2, zoom: 1, ...junk },
      { kind: 'viewport', x: 1, y: 2, zoom: 1 },
    ],
    [
      { kind: 'board', id: 'b1', ...junk },
      { kind: 'board', id: 'b1' },
    ],
    [
      { kind: 'board', id: 'b1', zoom: 'mid', ...junk },
      { kind: 'board', id: 'b1', zoom: 'mid' },
    ],
    [
      { kind: 'area', id: 'ar', ...junk },
      { kind: 'area', id: 'ar' },
    ],
    [
      { kind: 'lane', boardId: 'b1', laneId: 'lane-a', ...junk },
      { kind: 'lane', boardId: 'b1', laneId: 'lane-a' },
    ],
  ];
  const scopes: [unknown, ViewScope][] = [
    [{ kind: 'canvas', ...junk }, { kind: 'canvas' }],
    [
      { kind: 'area', areaId: 'ar', ...junk },
      { kind: 'area', areaId: 'ar' },
    ],
    [
      { kind: 'board', boardId: 'b1', ...junk },
      { kind: 'board', boardId: 'b1' },
    ],
  ];
  const filter = {
    ...junk,
    board: { boardId: 'b1', state: { ...EMPTY_FILTER, ...junk }, ...junk },
    cluster: { mode: 'dim', ...junk },
  };
  const cleanFilter = { board: { boardId: 'b1', state: EMPTY_FILTER } };

  test('view.add keeps only the known fields of the target, the scope, each filter part and the filter state', () => {
    for (const [target, stored] of targets) {
      const r = run(base(), add({ target: target as ViewTarget }));
      expect(r.doc.views[0]!.target, JSON.stringify(target)).toEqual(stored);
      expect((r.resolved as { view: View }).view.target).toEqual(stored);
    }
    for (const [scope, stored] of scopes) {
      const r = run(base(), add({ scope: scope as ViewScope }));
      expect(r.doc.views[0]!.scope, JSON.stringify(scope)).toEqual(stored);
      expect(r.inverse).toEqual({ type: 'view.remove', viewId: 'n1', scope: stored });
    }
    const r = run(base(), add({ filter: filter as unknown as View['filter'] }));
    expect(r.doc.views[0]!.filter).toEqual(cleanFilter);
    expect((r.resolved as { view: View }).view.filter).toEqual(cleanFilter);
  });

  test('view.update keeps only the known fields of a patched target and filter', () => {
    const scope: ViewScope = { kind: 'canvas' };
    for (const [target, stored] of targets) {
      const patch = { target } as { target: ViewTarget };
      const r = run(withViews(view()), { type: 'view.update', viewId: 'v1', scope, patch });
      expect(r.doc.views[0]!.target, JSON.stringify(target)).toEqual(stored);
      expect(r.resolved).toEqual({ type: 'view.update', viewId: 'v1', scope, patch: { target: stored } });
    }
    const patch = { filter } as unknown as { filter: View['filter'] };
    const r = run(withViews(view()), { type: 'view.update', viewId: 'v1', scope, patch });
    expect(r.doc.views[0]!.filter).toEqual(cleanFilter);
    expect(r.resolved).toEqual({ type: 'view.update', viewId: 'v1', scope, patch: { filter: cleanFilter } });
  });

  test('a malformed filter state is still refused, never quietly repaired', () => {
    const state = { ...EMPTY_FILTER, mode: 'blur' };
    const bad = add({ filter: { board: { boardId: 'b1', state } } as unknown as View['filter'] });
    expect(codeOf(() => run(base(), bad)).code).toBe('invalid');
  });
});

describe('filter string length', () => {
  const long = 'a'.repeat(256);
  const stateWith = (over: Record<string, unknown>) => ({ ...EMPTY_FILTER, ...over });
  const filterOf = (state: unknown) => ({ board: { boardId: 'b1', state } });

  test('view.add and view.update refuse a filter string longer than 255 characters, wherever it sits', () => {
    for (const filter of [
      filterOf(stateWith({ ownerIds: [long] })),
      filterOf(stateWith({ hiddenStatusIds: ['ok', long] })),
      filterOf(stateWith({ hiddenRelationTypeIds: [long] })),
      { board: { boardId: long, state: EMPTY_FILTER } },
    ]) {
      expect(codeOf(() => run(base(), add({ filter } as Partial<View>))).code).toBe('invalid');
      expect(
        codeOf(() =>
          run(withViews(view()), {
            type: 'view.update',
            viewId: 'v1',
            scope: { kind: 'canvas' },
            patch: { filter },
          } as CanvasCommand),
        ).code,
      ).toBe('invalid');
    }
    const ok = filterOf(stateWith({ ownerIds: ['a'.repeat(255)] }));
    expect(run(base(), add({ filter: ok } as Partial<View>)).doc.views).toHaveLength(1);
  });

  test('the migration drops over-long legacy filter values instead of refusing the view', () => {
    const saved: SavedView = {
      id: 'sv-1',
      name: 'Mine',
      filter: { ...EMPTY_FILTER, ownerIds: [long, 'kept'], hiddenStatusIds: [long] },
      viewport: null,
    };
    const made = legacyView({ id: 'b1' }, saved);
    expect(made.filter?.board?.state.ownerIds).toEqual(['kept']);
    expect(made.filter?.board?.state.hiddenStatusIds).toEqual([]);
    expect(viewShapeErrors(made)).toEqual([]);
  });
});

describe('view.update', () => {
  const canvas: ViewScope = { kind: 'canvas' };

  test('view.update changes only the patched fields', () => {
    const doc = withViews(view());
    const renamed = run(doc, { type: 'view.update', viewId: 'v1', scope: canvas, patch: { name: ' Renamed ' } });
    const target: ViewTarget = { kind: 'viewport', x: 5, y: 6, zoom: 1 };
    const moved = run(renamed.doc, { type: 'view.update', viewId: 'v1', scope: canvas, patch: { target } });
    expect(moved.doc.views).toEqual([view({ name: 'Renamed', target })]);
    expect(renamed.resolved).toEqual({ type: 'view.update', viewId: 'v1', scope: canvas, patch: { name: 'Renamed' } });
  });

  test('its inverse restores exactly the patched fields', () => {
    const doc = withViews(view());
    const filter = { board: { boardId: 'b1', state: EMPTY_FILTER } };
    const r = run(doc, { type: 'view.update', viewId: 'v1', scope: canvas, patch: { name: 'B', filter } });
    expect(r.inverse).toEqual({
      type: 'view.update',
      viewId: 'v1',
      scope: canvas,
      patch: { name: 'Payments', filter: null },
    });
    // Someone else re-targets the view meanwhile; the undo leaves that alone.
    const target: ViewTarget = { kind: 'board', id: 'b2' };
    const other = run(r.doc, { type: 'view.update', viewId: 'v1', scope: canvas, patch: { target } });
    expect(run(other.doc, r.inverse!).doc.views).toEqual([view({ target })]);
  });

  test('an unknown patch key and an empty patch are refused', () => {
    const doc = withViews(view());
    const update = (patch: unknown) => ({ type: 'view.update', viewId: 'v1', scope: canvas, patch }) as CanvasCommand;
    for (const patch of [
      {},
      { scope: { kind: 'canvas' } },
      { createdBy: STAMP },
      { id: 'v2' },
      { __proto__: 1 },
      null,
    ]) {
      expect(codeOf(() => run(doc, update(patch))).code, JSON.stringify(patch)).toBe('invalid');
    }
    expect(codeOf(() => run(doc, update({ name: '' }))).code).toBe('invalid');
    expect(codeOf(() => run(doc, update({ target: { kind: 'area', id: 'gone' } })))).toEqual({
      code: 'not_found',
      message: 'view target: area "gone" is not on canvas "ops"',
    });
    expect(codeOf(() => run(doc, { type: 'view.update', viewId: 'v9', scope: canvas, patch: { name: 'X' } }))).toEqual({
      code: 'not_found',
      message: 'view "v9" not found',
    });
  });

  test("a filter naming something gone is accepted: only the target's existence is checked", () => {
    const doc = withViews(view());
    const filter = { board: { boardId: 'b9', state: EMPTY_FILTER } };
    expect(
      run(doc, { type: 'view.update', viewId: 'v1', scope: canvas, patch: { filter } }).doc.views[0]!.filter,
    ).toEqual(filter);
  });
});

describe('view.remove', () => {
  test("view.remove's inverse restores the whole view, createdBy included", () => {
    const doc = withViews(view({ id: 'v0' }), view(), view({ id: 'v2' }));
    const r = run(doc, { type: 'view.remove', viewId: 'v1', scope: { kind: 'canvas' } });
    expect(r.doc.views.map((v) => v.id)).toEqual(['v0', 'v2']);
    expect(r.resolved).toEqual({ type: 'view.remove', viewId: 'v1', scope: { kind: 'canvas' } });
    expect(r.inverse).toEqual({ type: 'view.add', view: view() });
    // The undo puts it back (at the end: the picker sorts by name) with who made it.
    const removedViews = (viewId: Id) => (viewId === 'v1' ? [view()] : []);
    const undone = run(r.doc, r.inverse!, ctx({ undo: true, removedViews }));
    expect(undone.doc.views.find((v) => v.id === 'v1')).toEqual(view());
    expect(codeOf(() => run(r.doc, r.inverse!, ctx({ removedViews }))).message).toBe(
      'createdBy may be sent only by the undo of a removal of view "v1"',
    );
  });

  test("a view of another scope can't be edited by naming yours", () => {
    const doc = withViews(view());
    const mine: ViewScope = { kind: 'board', boardId: 'b1' };
    const refused = { code: 'conflict', message: 'view "v1" belongs to another scope' };
    expect(codeOf(() => run(doc, { type: 'view.update', viewId: 'v1', scope: mine, patch: { name: 'X' } }))).toEqual(
      refused,
    );
    expect(codeOf(() => run(doc, { type: 'view.remove', viewId: 'v1', scope: mine }))).toEqual(refused);
    const boardView = withViews(view({ scope: { kind: 'board', boardId: 'b1' } }));
    const other: ViewScope = { kind: 'board', boardId: 'b2' };
    expect(codeOf(() => run(boardView, { type: 'view.remove', viewId: 'v1', scope: other }))).toEqual(refused);
    expect(
      codeOf(() => run(boardView, { type: 'view.remove', viewId: 'v1', scope: null as unknown as ViewScope })),
    ).toEqual(refused);
    expect(codeOf(() => run(doc, { type: 'view.remove', viewId: 'v9', scope: mine }))).toEqual({
      code: 'not_found',
      message: 'view "v9" not found',
    });
  });
});

describe('replay', () => {
  test('replay of resolved gives the same doc and skips the existence checks', () => {
    let live = base();
    const replayed: CanvasCommand[] = [];
    const commands: CanvasCommand[] = [
      add({ target: { kind: 'lane', boardId: 'b1', laneId: 'lane-a' }, scope: { kind: 'board', boardId: 'b1' } }),
      add({ name: 'Two', target: { kind: 'area', id: 'ar' } }),
      { type: 'view.update', viewId: 'n1', scope: { kind: 'board', boardId: 'b1' }, patch: { name: 'One' } },
      { type: 'view.remove', viewId: 'n2', scope: { kind: 'canvas' } },
    ];
    const c = ctx();
    for (const command of commands) {
      const r = run(live, command, c);
      live = r.doc;
      replayed.push(r.resolved);
    }
    // Replay on a day the boards are gone: no lanes, no boards, no ids to hand out.
    const replay = ctx({
      boards: [],
      lanesOf: () => null,
      replay: true,
      newId: () => {
        throw new Error('no ids');
      },
    });
    let again = base();
    for (const command of replayed) again = run(again, command, replay).doc;
    expect(again).toEqual(live);
    // The shape checks stay.
    expect(codeOf(() => run(base(), add({ id: 'x', name: '' }), replay)).code).toBe('invalid');
  });
});

describe('available views', () => {
  const world = (over: { boards?: Id[]; doc?: CanvasDoc } = {}) =>
    viewWorld(over.doc ?? base(), over.boards ?? ['b1', 'b2'], (b) =>
      Object.hasOwn(LANES, b) ? (LANES[b] ?? null) : null,
    );

  test('viewAvailable hides views whose board, area or lane is gone', () => {
    const w = world({ boards: ['b2'] });
    const cases: [Partial<View>, ReturnType<typeof unavailableReason>][] = [
      [{ target: { kind: 'board', id: 'b1' } }, 'board'],
      [{ target: { kind: 'board', id: 'b2' } }, null],
      [{ target: { kind: 'area', id: 'gone' } }, 'area'],
      [{ target: { kind: 'area', id: 'ar' } }, null],
      [{ target: { kind: 'lane', boardId: 'b1', laneId: 'lane-a' } }, 'board'],
      [{ target: { kind: 'lane', boardId: 'b2', laneId: 'lane-a' } }, 'lane'],
      [{ target: { kind: 'lane', boardId: 'b2', laneId: 'lane-c' } }, null],
      [{ scope: { kind: 'board', boardId: 'b1' } }, 'board'],
      [{ scope: { kind: 'area', areaId: 'gone' } }, 'area'],
    ];
    for (const [over, reason] of cases) {
      const v = view(over);
      expect(unavailableReason(v, w), JSON.stringify(over)).toBe(reason);
      expect(viewAvailable(v, w)).toBe(reason === null);
    }
    const ok = view({ id: 'ok' });
    const gone = view({ id: 'gone', target: { kind: 'board', id: 'b1' } });
    expect(splitViews([gone, ok], w)).toEqual({ available: [ok], unavailable: [gone] });
  });

  test('a viewport view is always available', () => {
    const v = { target: { kind: 'viewport', x: 0, y: 0, zoom: 1 } as ViewTarget };
    expect(viewAvailable(v, world({ boards: [] }))).toBe(true);
  });

  test('a filter naming something gone keeps the view available', () => {
    const v = view({
      filter: { board: { boardId: 'b9', state: EMPTY_FILTER } },
    });
    expect(viewAvailable(v, world())).toBe(true);
  });

  test('unavailableReason names what is gone, the target first', () => {
    const v = view({ target: { kind: 'area', id: 'gone' }, scope: { kind: 'area', areaId: 'gone' } });
    expect(unavailableReason(v, world())).toBe('area');
  });

  test('checkTargetExists throws the phrases; without a scope it checks the target only', () => {
    const w = world();
    expect(() => checkTargetExists({ kind: 'area', id: 'ar' }, undefined, w)).not.toThrow();
    expect(codeOf(() => checkTargetExists({ kind: 'board', id: 'b9' }, undefined, w))).toEqual({
      code: 'not_found',
      message: 'view target: board "b9" is not on canvas "ops"',
    });
    expect(
      codeOf(() => checkTargetExists({ kind: 'area', id: 'ar' }, { kind: 'board', boardId: 'b9' }, w)).message,
    ).toBe('view scope: board "b9" is not on canvas "ops"');
  });

  test('nothing cascades: removing an area leaves its views', () => {
    const doc = withViews(view());
    const removed = run(doc, { type: 'area.remove', areaId: 'ar' });
    expect(removed.doc.views).toEqual([view()]);
    expect(viewAvailable(removed.doc.views[0]!, world({ doc: removed.doc }))).toBe(false);
    const back = run(removed.doc, removed.inverse!);
    expect(back.doc.views).toEqual(doc.views);
    expect(viewAvailable(back.doc.views[0]!, world({ doc: back.doc }))).toBe(true);
  });
});

describe('the saved-view migration', () => {
  const saved = (over: Partial<SavedView> = {}): SavedView => ({
    id: 'sv-1',
    name: 'Mine',
    filter: { ...EMPTY_FILTER },
    viewport: null,
    ...over,
  });

  test('legacyViewId keeps a valid id and hashes the rest, the same every time', () => {
    expect(legacyViewId('b1', 'sv-1')).toBe('b1.sv-1');
    expect(legacyViewId('b1', 'a_b.C-9')).toBe('b1.a_b.C-9');
    const hashed = legacyViewId('b1', 'my view!');
    expect(hashed).toMatch(/^b1\.h[0-9a-f]{16}$/);
    expect(legacyViewId('b1', 'my view!')).toBe(hashed);
    expect(legacyViewId('b1', 'my view?')).not.toBe(hashed);
    // FNV-1a 64 of the empty string is its offset basis.
    expect(legacyViewId('b1', '')).toBe('b1.hcbf29ce484222325');
    expect(hashed).toBe('b1.hf3b35b9f3813d14f');
    expect(legacyViewId('b1', 'x'.repeat(126))).toMatch(/^b1\.h[0-9a-f]{16}$/);
    for (const id of [hashed, legacyViewId('b1', ''), legacyViewId('b1', 'x'.repeat(126))]) {
      expect(id).toMatch(/^[A-Za-z0-9_.-]{1,128}$/);
    }
  });

  test('legacyView maps fitBoard and null to a fitted board, far, mid and close to a zoom, cuts names to 80 and names an empty one View', () => {
    const board = { id: 'b1' };
    const fitted = { kind: 'board', id: 'b1' };
    expect(legacyView(board, saved({ viewport: 'fitBoard' })).target).toEqual(fitted);
    expect(legacyView(board, saved({ viewport: null })).target).toEqual(fitted);
    for (const zoom of ['far', 'mid', 'close'] as const) {
      expect(legacyView(board, saved({ viewport: zoom })).target).toEqual({ kind: 'board', id: 'b1', zoom });
    }
    expect(legacyView(board, saved({ name: `  ${'n'.repeat(90)}  ` })).name).toBe('n'.repeat(MAX_VIEW_NAME));
    expect(legacyView(board, saved({ name: '   ' })).name).toBe('View');
    const hiddenStatusIds = ['s1'];
    expect(legacyView(board, saved({ filter: { ...EMPTY_FILTER, hiddenStatusIds } }))).toEqual({
      id: 'b1.sv-1',
      name: 'Mine',
      target: fitted,
      filter: { board: { boardId: 'b1', state: { ...EMPTY_FILTER, hiddenStatusIds } } },
      scope: { kind: 'board', boardId: 'b1' },
    });
  });

  test('legacyView cleans a stage-1 filter that was never checked: strings only, no repeats, at most 500 ids', () => {
    const many = Array.from({ length: MAX_FILTER_IDS + 100 }, (_, i) => `o${i}`);
    const filter = {
      hiddenStatusIds: [1, 's1', 's1', null, 's2'],
      hiddenTypeIds: 'nope',
      priorities: [1, 9, 1, null, 'x'],
      ownerIds: many,
      laneIds: null,
      provenance: ['person', 'robot', 'person'],
      changedOnly: 'yes',
      mode: 'dim',
      extra: true,
    } as unknown as SavedView['filter'];
    const state = legacyView({ id: 'b1' }, saved({ filter })).filter?.board?.state;
    expect(state).toEqual({
      ...EMPTY_FILTER,
      hiddenStatusIds: ['s1', 's2'],
      priorities: [1, null],
      ownerIds: many.slice(0, MAX_FILTER_IDS),
      provenance: ['person'],
      mode: 'dim',
    });
    expect(
      viewErrors({
        views: [{ ...legacyView({ id: 'b1' }, saved({ filter })), createdBy: { by: asAgentSelf, at: now } }],
      }),
    ).toEqual([]);
  });

  test('a view id with a dot is kept for the migration: refused from anyone else, never on replay or a logged restore', () => {
    const dotted = add({ id: 'b1.sv-a', scope: { kind: 'board', boardId: 'b1' } });
    expect(codeOf(() => run(base(), dotted))).toEqual({ code: 'invalid', message: MIGRATED_ID_MESSAGE });
    // Not even an agent that names itself "migration": only the server's migration sets the context flag.
    const claimed = ctx({ actor: { kind: 'agent', agentId: 'migration', initiative: 'self' } });
    expect(codeOf(() => run(base(), dotted, claimed))).toEqual({ code: 'invalid', message: MIGRATED_ID_MESSAGE });
    expect(run(base(), dotted, ctx({ migration: true })).doc.views.map((v) => v.id)).toEqual(['b1.sv-a']);
    expect(run(base(), dotted, ctx({ replay: true })).doc.views.map((v) => v.id)).toEqual(['b1.sv-a']);
    // Ids without a dot are anyone's, as before.
    expect(run(base(), add({ id: 'sv-a' })).doc.views.map((v) => v.id)).toEqual(['sv-a']);
  });

  test('the undo of removing a migrated view still brings it back as it was', () => {
    const migrated = view({
      id: 'b1.sv-a',
      target: { kind: 'board', id: 'b1' },
      scope: { kind: 'board', boardId: 'b1' },
    });
    const removed = run(withViews(migrated), { type: 'view.remove', viewId: 'b1.sv-a', scope: migrated.scope });
    const removedViews = (viewId: Id) => (viewId === 'b1.sv-a' ? [migrated] : []);
    const undone = run(removed.doc, removed.inverse!, ctx({ undo: true, removedViews }));
    expect(undone.doc.views).toEqual([migrated]);
    // The same add without the undo of a logged removal is refused.
    expect(codeOf(() => run(removed.doc, removed.inverse!, ctx({ removedViews }))).code).toBe('invalid');
  });

  test('sameLegacyView compares a stored view with what the migration makes, apart from createdBy', () => {
    const legacy = legacyView({ id: 'b1' }, saved());
    const stored: View = { ...structuredClone(legacy), createdBy: STAMP };
    expect(sameLegacyView(stored, legacy)).toBe(true);
    expect(sameLegacyView({ ...stored, name: 'Other' }, legacy)).toBe(false);
    expect(sameLegacyView({ ...stored, target: { kind: 'board', id: 'b1', zoom: 'far' } }, legacy)).toBe(false);
    expect(sameLegacyView({ ...stored, scope: { kind: 'canvas' } }, legacy)).toBe(false);
    expect(sameLegacyView({ ...stored, filter: null }, legacy)).toBe(false);
  });

  test('checkNewBoardWrite refuses a non-empty views, in a batch too, and lets views: [] and every other command pass', () => {
    const views = [saved()];
    const refusal = (cmd: Command) => {
      try {
        checkNewBoardWrite(cmd);
      } catch (e) {
        return e;
      }
      return null;
    };
    for (const cmd of [
      { type: 'config.update', patch: { views } },
      {
        type: 'batch',
        commands: [
          { type: 'lane.create', lane: { id: 'l', title: 'L' } },
          { type: 'config.update', patch: { title: 'T', views } },
        ],
      },
    ] as Command[]) {
      const e = refusal(cmd);
      expect(e).toBeInstanceOf(CommandError);
      expect(e).toMatchObject({ code: 'invalid', message: 'saved views are canvas views now: use view.add' });
    }
    for (const cmd of [
      { type: 'config.update', patch: { views: [] } },
      { type: 'config.update', patch: { title: 'T' } },
      { type: 'batch', commands: [{ type: 'config.update', patch: { views: [] } }] },
      { type: 'lane.create', lane: { id: 'l', title: 'L' } },
    ] as Command[]) {
      expect(refusal(cmd)).toBeNull();
    }
  });
});

describe('checkNewBoardWrite and clone.noted', () => {
  const noted = {
    type: 'clone.noted',
    owner: { boardId: 'b', seq: 1, command: 'card.update' },
    cloneIds: ['k1'],
  } as Command;
  const refusal = (cmd: Command) => {
    try {
      checkNewBoardWrite(cmd);
    } catch (e) {
      return e;
    }
    return null;
  };

  test('checkNewBoardWrite refuses clone.noted, alone and inside a batch', () => {
    const batch = {
      type: 'batch',
      commands: [{ type: 'lane.create', lane: { id: 'l', title: 'L' } }, noted],
    } as Command;
    for (const cmd of [noted, batch]) {
      const e = refusal(cmd);
      expect(e).toBeInstanceOf(CommandError);
      expect(e).toMatchObject({ code: 'invalid', message: '"clone.noted" is written by the server only' });
    }
  });

  test('other clone commands pass', () => {
    expect(refusal({ type: 'clone.remove', cloneId: 'k1' })).toBeNull();
  });
});

describe('checkNewBoardWrite and the arrivals', () => {
  const arrive = { type: 'card.arrive', from: { boardId: 'm', seq: 1 }, cards: [], heights: [] } as Command;
  const depart = { type: 'card.depart', to: { boardId: 'm', seq: 1 }, cardIds: [], heights: [] } as Command;
  const refusal = (cmd: Command) => {
    try {
      checkNewBoardWrite(cmd);
    } catch (e) {
      return e;
    }
    return null;
  };

  test('refuses card.arrive and card.depart, alone', () => {
    for (const cmd of [arrive, depart]) {
      expect(refusal(cmd), cmd.type).toMatchObject({
        code: 'invalid',
        message: `"${cmd.type}" is written by the server only`,
      });
    }
  });

  test('refuses them as batch steps', () => {
    // Mutation check: removing the batch scan lets a batched one through.
    for (const cmd of [arrive, depart]) {
      const batch = {
        type: 'batch',
        commands: [{ type: 'lane.create', lane: { id: 'l', title: 'L' } }, cmd],
      } as Command;
      expect(refusal(batch), cmd.type).toBeInstanceOf(CommandError);
    }
  });
});

describe('level', () => {
  const canvas: ViewScope = { kind: 'canvas' };
  const BAD_KIND = 'view level must be { kind: "boards" }, { kind: "boardTiles" } or { kind: "rollUp", depth }';
  const BAD_DEPTH = 'view level: depth must be a whole number from 0 to 199';
  const rollUp = (depth: number): ViewLevel => ({ kind: 'rollUp', depth });
  const update = (patch: unknown) => ({ type: 'view.update', viewId: 'v1', scope: canvas, patch }) as CanvasCommand;
  const shape = (level: unknown) =>
    viewShapeErrors({ name: 'V', target: { kind: 'area', id: 'ar' }, filter: null, level });

  test('level shape is checked on add, update and the personal route', () => {
    expect(MAX_LEVEL_DEPTH).toBe(199);
    for (const level of [{ kind: 'boards' }, { kind: 'boardTiles' }, rollUp(0), rollUp(199)]) {
      expect(levelErrors(level), JSON.stringify(level)).toEqual([]);
      expect(shape(level)).toEqual([]);
      expect(run(base(), add({ level } as Partial<View>)).doc.views[0]!.level).toEqual(level);
      expect(run(withViews(view()), update({ level })).doc.views[0]!.level).toEqual(level);
    }
    for (const depth of [-1, 1.5, 200, '1', undefined, Number.NaN, null]) {
      const level = { kind: 'rollUp', depth };
      expect(levelErrors(level), String(depth)).toEqual([BAD_DEPTH]);
      expect(shape(level)).toEqual([BAD_DEPTH]);
      expect(codeOf(() => run(base(), add({ level } as unknown as Partial<View>)))).toEqual({
        code: 'invalid',
        message: BAD_DEPTH,
      });
      expect(codeOf(() => run(withViews(view()), update({ level })))).toEqual({ code: 'invalid', message: BAD_DEPTH });
    }
    for (const level of [
      {},
      { depth: 1 },
      { kind: 'zoom' },
      { kind: 'zoom', depth: 1 },
      'boards',
      3,
      [],
      { kind: 7 },
    ]) {
      expect(levelErrors(level), JSON.stringify(level)).toEqual([BAD_KIND]);
      expect(shape(level)).toEqual([BAD_KIND]);
    }
    expect(cleanLevel({ kind: 'boardTiles', depth: 2 })).toEqual({ kind: 'boardTiles' });
    expect(levelNumber({ kind: 'rollUp', depth: 1 })).toBe(2);
    expect(levelNumber({ kind: 'rollUp', depth: 0 })).toBe(2);
    expect(levelNumber(BOARD_TILE_LEVEL)).toBe(1);
    expect(levelNumber({ kind: 'boards' })).toBe(0);
    // Extra keys are cleaned away, as cleanTarget does.
    expect(cleanLevel({ kind: 'boards', depth: 2, junk: 1 })).toEqual({ kind: 'boards' });
    expect(cleanLevel({ kind: 'rollUp', depth: 2, junk: 1 })).toEqual({ kind: 'rollUp', depth: 2 });
    expect(cleanLevel('x')).toBe('x');
    const sent = { kind: 'rollUp', depth: 1, junk: 1 } as unknown as ViewLevel;
    expect(run(base(), add({ level: sent } as Partial<View>)).doc.views[0]!.level).toEqual(rollUp(1));
    expect(run(withViews(view()), update({ level: sent })).doc.views[0]!.level).toEqual(rollUp(1));
  });

  test('a view without a level stores no key', () => {
    const added = run(base(), add({ id: 'x' }));
    expect(Object.hasOwn(added.doc.views[0]!, 'level')).toBe(false);
    expect(JSON.parse(JSON.stringify(added.doc.views[0]))).toEqual(added.doc.views[0]);
    expect(Object.hasOwn((added.resolved as { view: View }).view, 'level')).toBe(false);
    // A name-only update leaves the key out too.
    const renamed = run(withViews(view()), update({ name: 'R' }));
    expect(Object.hasOwn(renamed.doc.views[0]!, 'level')).toBe(false);
    // A doc from before PR 11 replays to itself through the JSON round trip.
    const old = withViews(view(), view({ id: 'v2' }));
    expect(validateCanvasDoc(JSON.parse(JSON.stringify(old)))).toEqual([]);
    expect(JSON.parse(JSON.stringify(old))).toEqual(old);
  });

  test('view.update sets and removes a level and undoes exactly', () => {
    const doc = withViews(view());
    const set = run(doc, update({ level: rollUp(1) }));
    expect(set.doc.views[0]!.level).toEqual(rollUp(1));
    expect(set.resolved).toEqual(update({ level: rollUp(1) }));
    expect(set.inverse).toEqual(update({ level: null }));
    const undone = run(set.doc, set.inverse!);
    expect(undone.doc.views).toEqual([view()]);
    expect(Object.hasOwn(undone.doc.views[0]!, 'level')).toBe(false);

    const pinned = withViews(view({ level: rollUp(2) }));
    const removed = run(pinned, update({ level: null }));
    expect(Object.hasOwn(removed.doc.views[0]!, 'level')).toBe(false);
    expect(removed.doc.views).toEqual([view()]);
    expect(removed.inverse).toEqual(update({ level: rollUp(2) }));
    expect(run(removed.doc, removed.inverse!).doc.views).toEqual(pinned.views);
    // Changing a level restores the earlier one.
    const changed = run(pinned, update({ level: { kind: 'boards' } }));
    expect(changed.inverse).toEqual(update({ level: rollUp(2) }));
  });

  test('removing a level logs level: null, and replaying the log gives the same doc', () => {
    const pinned = withViews(view({ level: rollUp(1) }));
    const removed = run(pinned, update({ level: null }));
    expect(removed.resolved).toEqual(update({ level: null }));
    // Replay of the logged command, and the peer's client applying it, both give the stored doc.
    const replayed = run(pinned, removed.resolved, ctx({ replay: true, boards: [], lanesOf: () => null }));
    expect(replayed.doc).toEqual(removed.doc);
    expect(applyCanvasCommand(structuredClone(pinned), removed.resolved, ctx()).doc).toEqual(removed.doc);
    // A first level logs as set and replays too.
    const first = run(withViews(view()), update({ level: rollUp(0) }));
    expect(run(withViews(view()), first.resolved, ctx({ replay: true })).doc).toEqual(first.doc);
    // Removing a level that was never there is still a patch naming level.
    const nothing = run(withViews(view()), update({ level: null }));
    expect(nothing.resolved).toEqual(update({ level: null }));
    expect(nothing.doc.views).toEqual([view()]);
  });

  test('a removed view with a level comes back whole on undo', () => {
    const pinned = view({ level: rollUp(1) });
    const doc = withViews(pinned);
    const r = run(doc, { type: 'view.remove', viewId: 'v1', scope: canvas });
    expect(r.inverse).toEqual({ type: 'view.add', view: pinned });
    const removedViews = (viewId: Id) => (viewId === 'v1' ? [pinned] : []);
    const undone = run(r.doc, r.inverse!, ctx({ undo: true, removedViews }));
    expect(undone.doc.views).toEqual([pinned]);
    expect(undone.doc.views[0]!.level).toEqual(rollUp(1));
  });

  test('a stored view with a malformed level is refused by viewErrors', () => {
    expect(viewErrors(withViews(view({ level: rollUp(3) })))).toEqual([]);
    expect(viewErrors(withViews(view({ level: { kind: 'boards' } })))).toEqual([]);
    const bad = (level: unknown) => viewErrors(withViews(view({ level: level as ViewLevel })));
    expect(bad({ kind: 'zoom' })).toEqual([`view v1: ${BAD_KIND}`]);
    expect(bad(rollUp(200))).toEqual([`view v1: ${BAD_DEPTH}`]);
    expect(bad(null)).toEqual([`view v1: ${BAD_KIND}`]);
    expect(validateCanvasDoc(withViews(view({ level: rollUp(-1) })))).toEqual([`view v1: ${BAD_DEPTH}`]);
  });

  test('view.add with level: null is refused', () => {
    expect(codeOf(() => run(base(), add({ level: null } as unknown as Partial<View>)))).toEqual({
      code: 'invalid',
      message: BAD_KIND,
    });
  });

  test('the empty-patch message lists level', () => {
    expect(codeOf(() => run(withViews(view()), update({})))).toEqual({
      code: 'invalid',
      message: 'view patch needs at least one of name, target, filter, level',
    });
  });
});
