import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CanvasCommand, CanvasDoc } from '../../shared/canvas';
import type { Board, Id } from '../../shared/types';
import {
  MAX_VIEW_NAME,
  type PersonalView,
  splitViews,
  unavailableReason,
  type View,
  type ViewCommand,
  type ViewLevel,
  type ViewTarget,
  type ViewWorld,
  viewWorld,
} from '../../shared/views';
import { errorText } from '../api';
import type { UndoStack } from '../interaction/undo';
import { OverlayHostContext } from './boardContexts';
import { boardAccess, managesCanvas, RolesContext } from './roles';
import { type PersonalViews, usePersonalViews } from './usePersonalViews';
import {
  type DrawnLane,
  frameLabel,
  frameOptions,
  pickerSections,
  type ScopeNames,
  type ShareOption,
  scopeLabel,
  shareLabel,
  shareOptions,
  updateToCurrent,
  type ViewCapture,
  type ViewFocus,
  type ViewPatch,
} from './views';

type AnyView = View | PersonalView;
const NO_PERSONAL: readonly PersonalView[] = [];

export interface ViewPickerProps {
  open: boolean;
  onClose: () => void;
  /** The canvas's shared views, as the canvas doc has them now. */
  shared: readonly View[];
  /** My own views on this canvas. */
  personal: readonly PersonalView[];
  /** My own views are still on their way: the numbers aren't final, so a digit waits for them. */
  loading?: boolean;
  focus: ViewFocus;
  names: ScopeNames;
  /** What a view's level pins, in words ("Platform, Product"); a canvas without levels has none to say. */
  levelName?: (level: ViewLevel) => string;
  /** What exists on the canvas: a view whose target or scope is gone is unavailable. */
  world: ViewWorld;
  /** Whether I may edit or delete the view: only then is it listed when unavailable. */
  canManage: (view: AnyView) => boolean;
  /** Only ever called with an available view. */
  onJump: (view: AnyView) => void;
  /** What "Save current view" offers, as the picker opened. */
  save: SaveChoices;
  writes: ViewWrites;
}

/** The choices of the save form; `capture` reads the camera and the filters at the moment of saving or updating. */
export interface SaveChoices {
  /** Just me first (the default), then the scopes the person may share with. */
  share: readonly ShareOption[];
  /** Exact position first (the default). */
  frames: readonly { target: ViewTarget; label: string }[];
  /** The focused board's filter is on: Include filters starts on, else it is off and disabled. */
  filterActive: boolean;
  /**
   * The level shown, as the picker opened, on a canvas with levels: "Pin level: <label>" starts on while pinned.
   * `replaces` says whether its tiles replace a board: a board or lane frame of such a board can't pin it.
   */
  level?: { label: string; pinned: boolean; replaces?: (boardId: Id) => boolean };
  capture: () => ViewCapture;
}

/** Where view edits go: shared ones as canvas commands (on the undo stack), personal ones to the person's own list. */
export interface ViewWrites {
  shared: (command: ViewCommand) => Promise<void>;
  personal: Pick<PersonalViews, 'create' | 'patch' | 'remove'>;
}

/** A shared view edit, sent and put on the canvas undo stack, as every canvas step; a refusal rejects. */
export function trackedViewSend(
  undo: UndoStack,
  send: (command: ViewCommand) => Promise<{ seq: number; inverse: ViewCommand | CanvasCommand | null }>,
): (command: ViewCommand) => Promise<void> {
  return (command) =>
    undo.track(
      send(command).then((entry) => {
        undo.push(entry, { kind: 'canvas' });
      }),
    );
}

const REASON: Record<NonNullable<ReturnType<typeof unavailableReason>>, string> = {
  board: 'board not on this canvas',
  area: 'area removed',
  lane: 'lane removed',
};

/** What can take focus in the picker, in tab order: Tab and Shift-Tab wrap inside it. */
const FOCUSABLE = 'input:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex="0"]';
/** A press on anything else in the picker keeps the focus where it is, so it never falls to the board. */
const CONTROL = 'input, select, textarea, button, label';

/** A Frame option is known by its kind (one of each), a Share-with option by its scope: the choice survives new options. */
const frameKey = (target: ViewTarget) => target.kind;
const shareKey = (option: ShareOption) => JSON.stringify(option);

const collator = new Intl.Collator(undefined, { numeric: true });

/**
 * The view picker: a popover owned by the canvas, mounted only while open (design call 25). Focus starts in the search;
 * 1–9 jump while it is empty, ↑/↓ move, Enter jumps to the highlighted (the first by default), Escape closes, and focus
 * goes back to where it was. Its keys never reach the board or a check-in walk.
 */
export function ViewPicker(props: ViewPickerProps) {
  return props.open ? <OpenPicker {...props} /> : null;
}

function OpenPicker({
  onClose,
  shared,
  personal,
  loading = false,
  focus,
  names,
  levelName,
  world,
  canManage,
  onJump,
  save,
  writes,
}: ViewPickerProps) {
  const host = useContext(OverlayHostContext);
  // Where focus was before the picker took it: it goes back there however the picker closes.
  const [returnTo] = useState(() => document.activeElement);
  const [search, setSearch] = useState('');
  const [activeAt, setActive] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const idBase = useId();

  const mine = useMemo(() => splitViews(personal, world), [personal, world]);
  const theirs = useMemo(() => splitViews(shared, world), [shared, world]);
  const sections = useMemo(
    () => pickerSections(theirs.available, mine.available, focus, search, names),
    [theirs.available, mine.available, focus, search, names],
  );
  const rows = useMemo(() => sections.flatMap((s) => s.rows), [sections]);
  const q = search.trim().toLowerCase();
  // The list can shrink while the picker is open (a live change): the highlight never points past its end.
  const active = Math.max(0, Math.min(activeAt, rows.length - 1));
  const unavailable = [...mine.unavailable, ...theirs.unavailable]
    .filter((v) => canManage(v) && (!q || v.name.toLowerCase().includes(q)))
    .sort((a, b) => collator.compare(a.name, b.name));

  const jump = (view: AnyView) => {
    onJump(view);
    onClose();
  };
  const latest = useRef({ rows, active, search, jump, onClose, loading });
  latest.current = { rows, active, search, jump, onClose, loading };
  /** The digit pressed while loading: V and 1 in one go must jump, not search for "1". Any other key drops it. */
  const held = useRef<string | null>(null);
  useEffect(() => {
    const digit = held.current;
    if (loading || digit === null) return;
    held.current = null;
    const { rows, search, jump } = latest.current;
    if (search !== '') return;
    const row = rows.find((r) => r.number === +digit);
    if (row) jump(row.view);
    else setSearch(digit);
  }, [loading]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const root = ref.current;
      // Focus stays inside the open picker: Tab and Shift-Tab wrap (and bring a focus that got out back in).
      if (e.key === 'Tab' && root) {
        const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)];
        const first = items[0];
        const last = items.at(-1);
        const at = document.activeElement;
        if (first && last && (!root.contains(at) || at === (e.shiftKey ? first : last))) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus({ preventScroll: true });
        }
        return;
      }
      const { rows, active, search, jump, onClose, loading } = latest.current;
      held.current = null;
      const target = e.target as HTMLElement | null;
      // A field of its own (renaming) takes its own Escape; the picker's keys are the search field's.
      if (e.key === 'Escape' && !target?.closest?.('[data-own-escape]')) {
        e.preventDefault();
        e.stopPropagation();
        return onClose();
      }
      if (target !== searchRef.current) return;
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (loading && plain && search === '' && /^[1-9]$/.test(e.key)) {
        e.preventDefault();
        e.stopPropagation();
        held.current = e.key;
        return;
      }
      const numbered = plain && search === '' && /^[1-9]$/.test(e.key) ? rows.find((r) => r.number === +e.key) : null;
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (e.key !== 'Enter' && step === 0 && !numbered) return;
      e.preventDefault();
      e.stopPropagation();
      if (numbered) return jump(numbered.view);
      if (step !== 0) return setActive(Math.min(rows.length - 1, Math.max(0, active + step)));
      const row = rows[active];
      if (row) jump(row.view);
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      // The Views button toggles the picker itself.
      if (!ref.current?.contains(target) && !target.closest?.('[data-views-toggle]')) latest.current.onClose();
    };
    searchRef.current?.focus({ preventScroll: true });
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
      if (returnTo instanceof HTMLElement && returnTo.isConnected) returnTo.focus({ preventScroll: true });
    };
  }, [returnTo]);

  const optionId = (i: number) => `${idBase}-${i}`;
  useEffect(() => {
    document.getElementById(`${idBase}-${active}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [idBase, active]);

  // --- writes: one view each; a refusal says so in the notice line ---------------------------------------------------
  const run = (write: () => Promise<unknown>, done?: () => void): Promise<void> => {
    setNotice(null);
    return write().then(
      () => done?.(),
      (e: Error) => setNotice(errorText(e)),
    );
  };
  const patchView = (view: AnyView, patch: ViewPatch, done?: () => void) =>
    run(
      () =>
        'scope' in view
          ? writes.shared({ type: 'view.update', viewId: view.id, scope: view.scope, patch })
          : writes.personal.patch(view.id, patch),
      done,
    );
  const removeView = (view: AnyView) =>
    run(() =>
      'scope' in view
        ? writes.shared({ type: 'view.remove', viewId: view.id, scope: view.scope })
        : writes.personal.remove(view.id),
    );

  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  // Delete (and Remove) ask once, on the same button: "Delete?" (design call 21).
  const [armed, setArmed] = useState<string | null>(null);

  const actions = (view: AnyView, removeLabel: 'Delete' | 'Remove') => (
    // biome-ignore lint/a11y/noStaticElementInteractions: only keeps a press on the buttons from jumping
    // biome-ignore lint/a11y/useKeyWithClickEvents: the buttons inside take their own keys
    <span className="view-actions" onClick={(e) => e.stopPropagation()}>
      {removeLabel === 'Delete' && (
        <button type="button" onClick={() => setRenaming({ id: view.id, name: view.name })}>
          Rename
        </button>
      )}
      {removeLabel === 'Delete' && (view.target.kind === 'viewport' || view.filter || view.level) && (
        <button
          type="button"
          title="Update to current"
          aria-label="Update to current"
          onClick={() => {
            const patch = updateToCurrent(view, save.capture());
            if (patch) patchView(view, patch);
          }}
        >
          Update
        </button>
      )}
      <button
        type="button"
        className={armed === view.id ? 'danger' : undefined}
        data-testid={`view-${removeLabel.toLowerCase()}-${view.id}`}
        onClick={() => {
          if (armed !== view.id) return setArmed(view.id);
          setArmed(null);
          removeView(view);
        }}
        onBlur={() => setArmed((a) => (a === view.id ? null : a))}
      >
        {armed === view.id ? `${removeLabel}?` : removeLabel}
      </button>
    </span>
  );

  const renameField = (view: AnyView) => (
    <input
      className="view-rename"
      aria-label="Rename view"
      data-own-escape=""
      // biome-ignore lint/a11y/noAutofocus: Rename puts the cursor in the name it opens
      autoFocus
      maxLength={MAX_VIEW_NAME}
      value={renaming?.name ?? ''}
      onClick={(e) => e.stopPropagation()}
      onChange={(e) => setRenaming({ id: view.id, name: e.target.value })}
      onBlur={() => setRenaming(null)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          setRenaming(null);
          searchRef.current?.focus({ preventScroll: true });
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const name = (renaming?.name ?? '').trim();
          // The field closes once the name is taken; a refusal leaves it open with what was typed.
          const done = () => {
            setRenaming(null);
            searchRef.current?.focus({ preventScroll: true });
          };
          if (name && name !== view.name) void patchView(view, { name }, done);
          else done();
        }
      }}
    />
  );

  let index = 0;
  const picker = (
    <div
      ref={ref}
      role="dialog"
      aria-label="Views"
      className="view-picker"
      data-testid="view-picker"
      data-no-shortcuts=""
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest(CONTROL)) e.preventDefault();
      }}
    >
      <input
        ref={searchRef}
        data-testid="view-search"
        role="combobox"
        aria-label="Search views"
        aria-expanded
        aria-controls={`${idBase}-list`}
        aria-activedescendant={rows[active] ? optionId(active) : undefined}
        placeholder="Search views"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setActive(0);
        }}
      />
      <div id={`${idBase}-list`} role="listbox" aria-label="Saved views" className="view-list">
        {sections.length === 0 && unavailable.length === 0 && (
          <p className="muted">{q ? 'No view matches' : 'No views yet'}</p>
        )}
        {sections.map((section) => (
          // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; these rows are options
          <div key={section.key} role="group" aria-label={section.label} data-testid={`view-section-${section.key}`}>
            <div className="view-section-label">{section.label}</div>
            {section.rows.map(({ view, number }) => {
              const i = index++;
              const editing = renaming?.id === view.id;
              return (
                // biome-ignore lint/a11y/useKeyWithClickEvents: the picker's keys (digits, arrows, Enter, Esc) are taken on the window
                <div
                  key={view.id}
                  id={optionId(i)}
                  role="option"
                  tabIndex={-1}
                  aria-selected={i === active}
                  data-testid={`view-row-${view.id}`}
                  className={i === active ? 'view-row active' : 'view-row'}
                  onPointerEnter={() => setActive(i)}
                  onClick={() => {
                    if (!editing) jump(view);
                  }}
                >
                  <span className="view-number">{number ?? ''}</span>
                  {editing ? renameField(view) : <span className="view-name">{view.name}</span>}
                  {section.key === 'elsewhere' && 'scope' in view && (
                    <span className="view-scope">{scopeLabel(view.scope, names)}</span>
                  )}
                  {view.level && levelName && (
                    <span className="view-level" data-testid={`view-level-${view.id}`}>
                      · pins {levelName(view.level)}
                    </span>
                  )}
                  {!editing && canManage(view) && actions(view, 'Delete')}
                </div>
              );
            })}
          </div>
        ))}
        {unavailable.length > 0 && (
          // biome-ignore lint/a11y/useSemanticElements: a fieldset is for form controls; these rows are options
          <div role="group" aria-label="Unavailable" data-testid="view-unavailable">
            <div className="view-section-label">{`Unavailable (${unavailable.length})`}</div>
            {unavailable.map((view) => {
              const reason = unavailableReason(view, world);
              return (
                <div key={view.id} className="view-row unavailable" data-testid={`view-gone-${view.id}`}>
                  <span className="view-number" />
                  <span className="view-name">{view.name}</span>
                  <span className="view-scope" data-testid={`view-reason-${view.id}`}>
                    {reason ? REASON[reason] : ''}
                  </span>
                  {actions(view, 'Remove')}
                </div>
              );
            })}
          </div>
        )}
      </div>
      <SaveForm save={save} writes={writes} run={run} names={names} />
      {notice && (
        <p className="view-notice" role="status" data-testid="view-notice">
          {notice}
        </p>
      )}
    </div>
  );
  return createPortal(picker, host ?? document.body);
}

/**
 * "Save current view": a name, then Frame (Exact position by default), Share with (Just me by default) and Include
 * filters (on when a filter is), so the commonest case is one Enter (design call 22).
 */
function SaveForm({
  save,
  writes,
  run,
  names,
}: {
  save: SaveChoices;
  writes: ViewWrites;
  run: (write: () => Promise<unknown>, done?: () => void) => Promise<void>;
  names: ScopeNames;
}) {
  const [name, setName] = useState('');
  // One save at a time: a second Enter while the first is on its way would save the view twice.
  const [saving, setSaving] = useState(false);
  // Kept by identity: a live role change may take options away or move them. A choice that went falls back to the
  // first option (Exact position, Just me), and the selects show it.
  const [frameChoice, setFrame] = useState<string | null>(null);
  const [shareChoice, setShare] = useState<string | null>(null);
  const frame = save.frames.find((f) => frameKey(f.target) === frameChoice) ?? save.frames[0];
  const share = save.share.find((o) => shareKey(o) === shareChoice) ?? save.share[0];
  const [include, setInclude] = useState(true);
  const included = save.filterActive && include;
  // "Pin level" starts on while a level is pinned; a choice made in the form stands. It is off, and can't be turned on,
  // for a board or lane frame whose board the level replaces: the view would land under a tile (final review I1).
  const [pinChoice, setPinChoice] = useState<boolean | null>(null);
  const framed = frame?.target;
  const framedBoard = framed?.kind === 'board' ? framed.id : framed?.kind === 'lane' ? framed.boardId : null;
  const hidesFrame = !!framedBoard && !!save.level?.replaces?.(framedBoard);
  const pinLevel = !!save.level && !hidesFrame && (pinChoice ?? save.level.pinned);
  const idBase = useId();
  return (
    <form
      className="view-save"
      data-testid="view-save"
      onSubmit={(e) => {
        e.preventDefault();
        const trimmed = name.trim();
        const choice = frame;
        const scope = share;
        if (!trimmed || !choice || !scope || saving) return;
        const now = save.capture();
        const view = {
          name: trimmed,
          target: choice.target.kind === 'viewport' ? now.viewport : choice.target,
          filter: included ? now.filter : null,
          ...(pinLevel && now.level ? { level: now.level } : {}),
        };
        setSaving(true);
        void run(
          () =>
            scope === 'personal'
              ? writes.personal.create(view)
              : writes.shared({ type: 'view.add', view: { ...view, scope } }),
          () => setName(''),
        ).finally(() => setSaving(false));
      }}
    >
      <input
        aria-label="View name"
        placeholder="Save current view as…"
        maxLength={MAX_VIEW_NAME}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="view-save-options">
        <label htmlFor={`${idBase}-frame`}>Frame</label>
        <select
          id={`${idBase}-frame`}
          value={frame ? frameKey(frame.target) : ''}
          onChange={(e) => setFrame(e.target.value)}
        >
          {save.frames.map((f) => (
            <option key={frameKey(f.target)} value={frameKey(f.target)}>
              {f.label}
            </option>
          ))}
        </select>
        <label htmlFor={`${idBase}-share`}>Share with</label>
        <select id={`${idBase}-share`} value={share ? shareKey(share) : ''} onChange={(e) => setShare(e.target.value)}>
          {save.share.map((option) => (
            <option key={shareKey(option)} value={shareKey(option)}>
              {shareLabel(option, names)}
            </option>
          ))}
        </select>
        <label className="view-include">
          <input
            type="checkbox"
            checked={included}
            disabled={!save.filterActive}
            onChange={(e) => setInclude(e.target.checked)}
          />
          Include filters
        </label>
        {save.level && (
          <label className="view-include">
            <input
              type="checkbox"
              data-testid="view-save-level"
              checked={pinLevel}
              disabled={hidesFrame}
              onChange={(e) => setPinChoice(e.target.checked)}
            />
            Pin level: {save.level.label}
            {hidesFrame && (
              <span className="view-save-level-reason" data-testid="view-save-level-reason">
                {' '}
                (it hides this board)
              </span>
            )}
          </label>
        )}
      </div>
      <button type="submit" disabled={!name.trim() || saving}>
        Save current view
      </button>
    </form>
  );
}

/** What the canvas reads for the save form: the camera and filters now, and the focused board's lanes as drawn. */
export interface ViewHere extends ViewCapture {
  filterActive: boolean;
  /** The level shown, on a canvas with levels. */
  levelOffer?: SaveChoices['level'];
  lanes: readonly DrawnLane[];
}

/**
 * The picker as the canvas opens it: my views are read as it opens (it is mounted only while open), the shared ones
 * come with the canvas doc, so a `canvas.change` updates it in place. Who may manage a view decides whether it is listed
 * when unavailable, and whether it can be renamed, updated or deleted: a board's admin its board's, a canvas admin the
 * area's and canvas's. Share with offers exactly those scopes.
 */
export function CanvasViewPicker({
  doc,
  boards,
  focused,
  here,
  sendView,
  levelName,
  only,
  onClose,
  onJump,
}: {
  doc: CanvasDoc;
  /** The boards drawn on the canvas. */
  boards: readonly Board[];
  focused: Board | null;
  here: () => ViewHere;
  /** Sends a shared view's command and puts it on the canvas undo stack. */
  sendView: (command: ViewCommand) => Promise<void>;
  levelName?: (level: ViewLevel) => string;
  /** Lists only the shared views it keeps, and none of mine (a board's decorator: that board's own views). */
  only?: (view: View) => boolean;
  onClose: () => void;
  onJump: (view: AnyView) => void;
}) {
  const roles = useContext(RolesContext);
  const canManageCanvas = managesCanvas(roles);
  const personal = usePersonalViews(doc.id);
  const world = useMemo(() => {
    const byId = new Map(boards.map((b) => [b.id, b]));
    return viewWorld(doc, byId.keys(), (id) => byId.get(id)?.lanes.map((l) => l.id) ?? null);
  }, [doc, boards]);
  const names = useMemo<ScopeNames>(() => {
    const titles = new Map(boards.map((b) => [b.id, b.title]));
    const areas = new Map(doc.areas.map((a) => [a.id, a.title]));
    return { board: (id) => titles.get(id), area: (id) => areas.get(id) };
  }, [doc, boards]);
  const focus = useMemo<ViewFocus>(
    () => ({
      boardId: focused?.id ?? null,
      areaId: (focused && doc.placements[focused.id]?.areaId) || null,
    }),
    [focused, doc],
  );
  // The choices are those of the moment the picker opened; the camera and the filters are read again on Save.
  const [opened] = useState(here);
  const save = useMemo<SaveChoices>(() => {
    const laneTitle = (id: string) => focused?.lanes.find((l) => l.id === id)?.title;
    return {
      share: shareOptions(focus, roles),
      frames: frameOptions(focus, opened.lanes, opened.viewport).map((target) => ({
        target,
        label: frameLabel(target, names, laneTitle),
      })),
      filterActive: opened.filterActive,
      ...(opened.levelOffer ? { level: opened.levelOffer } : {}),
      capture: here,
    };
  }, [focus, roles, opened, names, focused, here]);
  const writes = useMemo<ViewWrites>(() => ({ shared: sendView, personal }), [sendView, personal]);
  const shared = useMemo(() => (only ? doc.views.filter(only) : doc.views), [doc.views, only]);
  const canManage = (view: AnyView) => {
    if (!('scope' in view)) return true;
    switch (view.scope.kind) {
      case 'board':
        return boardAccess(roles, view.scope.boardId).canManageBoard;
      default:
        return canManageCanvas;
    }
  };
  return (
    <ViewPicker
      open
      onClose={onClose}
      shared={shared}
      personal={only ? NO_PERSONAL : personal.views}
      loading={!only && !personal.loaded}
      focus={focus}
      names={names}
      levelName={levelName}
      world={world}
      canManage={canManage}
      onJump={onJump}
      save={save}
      writes={writes}
    />
  );
}
