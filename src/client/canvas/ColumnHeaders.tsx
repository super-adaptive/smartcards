import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { boardLayout, COLUMN_HEAD_H, columnBands, minColumnWidth, minLanesWidth } from '../../shared/layout';
import { itemsOf } from '../../shared/storyMap';
import type { Board, Command, Id, ZoneDef, ZonePatch } from '../../shared/types';
import { columnLaneTitle, type StoryMain } from '../storyMap/storyMap';
import { boardAllows } from './boardAllows';
import { StoryMainsContext } from './boardContexts';
import { LookBadge } from './columnIcon';
import { useAxisDrag } from './LaneHeader';
import { LookFields } from './LookFields';
import { useBoardAccess } from './roles';

type Send = (command: Command, onError?: () => void) => void;

interface Props {
  board: Board;
  headerWidth: number;
  /** Lane content width on screen (a lane-width drag in progress passes its preview); the last column reaches it. */
  contentWidth: number;
  /** Height of all lanes together: tints and separators run the full board. */
  total: number;
  send: Send;
  getZoom?: () => number;
}

/** The toolbar's "+ Column": a column at the right; a board's first one spans the lanes and takes every card in. */
export function addColumn(board: Board): Command {
  return { type: 'zone.add', zone: { name: `Column ${board.zones.length + 1}` } };
}

/**
 * Columns (stored as zones): a tint and a separator per column across every lane, and above the top lane a header row
 * with each column's icon or logo and name. Editors resize a column from its header's right edge and open its editor
 * with a click on the header; the toolbar's "+ Column" adds one. A board without columns draws nothing here.
 */
export function ColumnHeaders({ board, headerWidth, contentWidth, total, send, getZoom = () => 1 }: Props) {
  const { canWrite } = useBoardAccess(board.id);
  const [editing, setEditing] = useState<{ id: Id; anchor: DOMRect } | null>(null);
  const [resizing, setResizing] = useState<{ id: Id; width: number } | null>(null);
  const zones = columnBands(board, contentWidth);
  const editingZone = editing && board.zones.find((z) => z.id === editing.id);
  const main = useContext(StoryMainsContext).get(board.id);
  return (
    <>
      {zones.map((z) =>
        z.color && z.color !== 'none' ? (
          <div
            key={`tint-${z.id}`}
            className={`column-tint tint-${z.color}`}
            data-testid={`column-tint-${z.id}`}
            style={{ left: headerWidth + z.x, width: z.width, height: total }}
          />
        ) : null,
      )}
      {zones.map((z) => (
        <div key={`line-${z.id}`} className="zone-line" style={{ left: headerWidth + z.x, height: total }} />
      ))}
      {zones.map((z, i) => (
        <ColumnHead
          key={z.id}
          board={board}
          zone={z}
          last={i === zones.length - 1}
          left={headerWidth + z.x}
          canWrite={canWrite}
          feeds={board.storyMap ? columnLaneTitle(board, z.id, main) : null}
          onOpen={(anchor) => setEditing({ id: z.id, anchor })}
          onResizePreview={(width) => setResizing(width === null ? null : { id: z.id, width })}
          send={send}
          getZoom={getZoom}
        />
      ))}
      {resizing && (
        <div
          className="layout-resize-guide"
          data-testid="column-resize-guide"
          style={{
            left: headerWidth + (zones.find((z) => z.id === resizing.id)?.x ?? 0) + resizing.width,
            top: -COLUMN_HEAD_H,
            height: total + COLUMN_HEAD_H,
          }}
        />
      )}
      {editing &&
        editingZone &&
        createPortal(
          <ColumnEditor
            board={board}
            zone={editingZone}
            anchor={editing.anchor}
            send={send}
            onClose={() => setEditing(null)}
          />,
          document.body,
        )}
    </>
  );
}

function ColumnHead({
  board,
  zone,
  last,
  left,
  canWrite,
  feeds,
  onOpen,
  onResizePreview,
  send,
  getZoom,
}: {
  board: Board;
  /** The column as drawn (`columnBands`): the last one reaches the lanes' right edge. */
  zone: ZoneDef;
  /** The last column's edge is the lanes' edge: dragging it resizes the lanes too. */
  last: boolean;
  left: number;
  canWrite: boolean;
  /** On a story map: the title of the main board lane this column feeds. */
  feeds: string | null;
  onOpen: (anchor: DOMRect) => void;
  onResizePreview: (width: number | null) => void;
  send: Send;
  getZoom: () => number;
}) {
  const min = Math.max(minColumnWidth(board, zone.id), last ? minLanesWidth(board) - zone.x : 0);
  const widthFor = (delta: number) => Math.max(min, Math.round(zone.width + delta));
  const drag = useAxisDrag(
    'x',
    getZoom,
    (delta) => onResizePreview(delta === 0 ? null : widthFor(delta)),
    (delta) => {
      const width = widthFor(delta);
      if (width === zone.width) return;
      const resize: Command = { type: 'zone.update', zoneId: zone.id, patch: { width } };
      // Narrowing the last column narrows the lanes with it, in one undo step; widening it widens them by itself.
      if (last && width < zone.width) {
        const layout = { ...boardLayout(board), contentWidth: zone.x + width };
        send({ type: 'batch', commands: [resize, { type: 'config.update', patch: { layout } }] });
      } else send(resize);
    },
  );
  const label: ReactNode = (
    <>
      <LookBadge look={zone} />
      <span className="column-name">{zone.name}</span>
      {feeds !== null && (
        <span className="column-lane" data-testid={`story-column-lane-${zone.id}`}>
          {`→ ${feeds}`}
        </span>
      )}
    </>
  );
  return (
    <div
      className={`column-head${zone.color && zone.color !== 'none' ? ` tint-${zone.color}` : ''}`}
      data-testid={`column-head-${zone.id}`}
      style={{ left, width: zone.width, top: -COLUMN_HEAD_H, height: COLUMN_HEAD_H - 4 }}
      title={zone.description || undefined}
    >
      {canWrite ? (
        <button
          type="button"
          className="column-head-button nodrag nopan"
          aria-label={`Column ${zone.name}: edit`}
          onClick={(e) => onOpen(e.currentTarget.getBoundingClientRect())}
        >
          {label}
        </button>
      ) : (
        <div className="column-head-button">{label}</div>
      )}
      {canWrite && (
        <div
          className="column-resize nodrag nopan"
          data-testid={`column-resize-${zone.id}`}
          title="Drag to resize the column"
          {...drag}
        />
      )}
    </div>
  );
}

/** Popover (not a dialog) to edit one column; every change is sent right away, so ⌘Z undoes each one. */
export function ColumnEditor({
  board,
  zone,
  anchor,
  send,
  onClose,
}: {
  board: Board;
  zone: ZoneDef;
  anchor: Pick<DOMRect, 'left' | 'bottom'>;
  send: Send;
  onClose: () => void;
}) {
  const [name, setName] = useState(zone.name);
  const [nameDirty, setNameDirty] = useState(false);
  const [description, setDescription] = useState(zone.description ?? '');
  const [descriptionDirty, setDescriptionDirty] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  // A story map's column holds cards and released items, in slots; both stop it from being removed.
  const cardCount = board.storyMap
    ? itemsOf(board).filter((i) => i.zoneId === zone.id).length
    : board.cards.filter((c) => c.zoneId === zone.id).length;
  const sorted = [...board.zones].sort((a, b) => a.x - b.x);
  const index = sorted.findIndex((z) => z.id === zone.id);

  // Closing blurs the focused field first, so a name or description being typed is saved, not lost.
  const close = useRef(onClose);
  close.current = () => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && ref.current?.contains(focused)) focused.blur();
    onClose();
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close.current();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, []);

  // Each edit names only what it changes; the server applies it to the column as it is then, so quick edits in a
  // row, or someone else's at the same time, never overwrite each other.
  const patch = (changes: ZonePatch) => send({ type: 'zone.update', zoneId: zone.id, patch: changes });
  // A field the viewer has not typed in follows the board, so closing never writes back a name someone else changed.
  if (!nameDirty && name !== zone.name) setName(zone.name);
  if (!descriptionDirty && description !== (zone.description ?? '')) setDescription(zone.description ?? '');
  const saveName = () => {
    if (!nameDirty) return;
    setNameDirty(false);
    const trimmed = name.trim();
    if (!trimmed) setName(zone.name);
    else if (trimmed !== zone.name) patch({ name: trimmed });
  };
  const saveDescription = () => {
    if (!descriptionDirty) return;
    setDescriptionDirty(false);
    const trimmed = description.trim();
    if (trimmed !== (zone.description ?? '')) patch({ description: trimmed || null });
  };
  const remove = () => {
    if (cardCount > 0) {
      // A story map's column holds released items as well as cards: both are named as items.
      const noun = board.storyMap ? 'item' : 'card';
      setMessage(`Move its ${cardCount} ${noun}${cardCount === 1 ? '' : 's'} out first.`);
      return;
    }
    // A story map's columns come and go through its own commands, which also pack the columns to the right.
    send(
      board.storyMap ? { type: 'storyMap.removeColumn', zoneId: zone.id } : { type: 'zone.remove', zoneId: zone.id },
    );
    onClose();
  };

  return (
    <section
      ref={ref}
      className="column-editor"
      aria-label={`Column ${zone.name}`}
      data-testid="column-editor"
      style={{ left: Math.max(8, anchor.left), top: anchor.bottom + 6 }}
    >
      <label className="column-editor-row">
        <span>Name</span>
        <input
          value={name}
          aria-label="Column name"
          onChange={(e) => {
            setName(e.target.value);
            setNameDirty(true);
          }}
          onBlur={saveName}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
      </label>
      <label className="column-editor-row">
        <span>Description</span>
        <textarea
          value={description}
          rows={2}
          aria-label="Column description"
          onChange={(e) => {
            setDescription(e.target.value);
            setDescriptionDirty(true);
          }}
          onBlur={saveDescription}
        />
      </label>
      <LookFields look={zone} onPatch={patch} onError={setMessage} />
      <div className="column-editor-actions">
        <button
          type="button"
          aria-label="Move column left"
          disabled={index <= 0}
          onClick={() => send({ type: 'zone.move', zoneId: zone.id, step: -1 })}
        >
          ◀
        </button>
        <button
          type="button"
          aria-label="Move column right"
          disabled={index < 0 || index >= sorted.length - 1}
          onClick={() => send({ type: 'zone.move', zoneId: zone.id, step: 1 })}
        >
          ▶
        </button>
        <span className="column-editor-spacer" />
        {boardAllows(board, board.storyMap ? 'storyMap.removeColumn' : 'zone.remove') && (
          <button type="button" className="column-delete" onClick={remove}>
            {board.storyMap ? 'Remove column' : 'Delete column'}
          </button>
        )}
        <button type="button" onClick={() => close.current()}>
          Done
        </button>
      </div>
      {message && (
        <p className="column-editor-message" role="status">
          {message}
        </p>
      )}
    </section>
  );
}

/**
 * "+ Column" on a story map: a popover (not a dialog) like the column editor, with one more field, the main board lane
 * the new column feeds. The first lane no column feeds yet is preselected; Add sends `storyMap.addColumn`.
 */
export function StoryColumnAdder({
  board,
  main,
  anchor,
  send,
  onClose,
}: {
  board: Board;
  main: StoryMain;
  anchor: Pick<DOMRect, 'left' | 'bottom'>;
  send: Send;
  onClose: () => void;
}) {
  const fed = new Set(Object.values(board.storyMap?.columns ?? {}));
  const firstFree = (main.lanes.find((l) => !fed.has(l.id)) ?? main.lanes[0])?.id ?? '';
  const [name, setName] = useState(`Column ${board.zones.length + 1}`);
  const [laneId, setLaneId] = useState(firstFree);
  const ref = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close.current();
    };
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close.current();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown);
    };
  }, []);
  const add = () => {
    const trimmed = name.trim();
    if (!trimmed || !laneId) return;
    send({ type: 'storyMap.addColumn', column: { name: trimmed }, laneId });
    onClose();
  };
  return createPortal(
    <section
      ref={ref}
      className="column-editor"
      aria-label="New column"
      data-testid="story-column-adder"
      style={{ left: Math.max(8, anchor.left), top: anchor.bottom + 6 }}
    >
      <label className="column-editor-row">
        <span>Name</span>
        <input
          value={name}
          aria-label="Column name"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') add();
          }}
        />
      </label>
      <label className="column-editor-row">
        <span>Main board lane</span>
        <select
          value={laneId}
          data-testid="story-column-lane-select"
          aria-label="Main board lane"
          onChange={(e) => setLaneId(e.target.value)}
        >
          {main.lanes.map((l) => (
            <option key={l.id} value={l.id}>
              {l.title}
            </option>
          ))}
        </select>
      </label>
      <div className="column-editor-actions">
        <span className="column-editor-spacer" />
        <button type="button" disabled={!name.trim() || !laneId} onClick={add}>
          Add column
        </button>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
      {main.lanes.length === 0 && (
        <p className="column-editor-message" role="status">
          {`${main.title} has no lanes to feed yet.`}
        </p>
      )}
    </section>,
    document.body,
  );
}
