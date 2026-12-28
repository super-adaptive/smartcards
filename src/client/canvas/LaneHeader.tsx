import {
  type CSSProperties,
  createContext,
  type PointerEvent as ReactPointerEvent,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { allLinkedProgress, isReadyToClose, laneRollup } from '../../shared/derive';
import {
  boardLayout,
  CARD_W,
  COLLAPSED_HEAD_H,
  COLLAPSED_ROW_H,
  type LaneTops,
  MAX_HEADER_WIDTH,
  MIN_HEADER_WIDTH,
  minContentWidth,
  minLaneHeight,
} from '../../shared/layout';
import { tidyLanePlan } from '../../shared/placement';
import type { Actor, Board, BoardLayout, Command, Lane, Stamp, ValueCard } from '../../shared/types';
import { laneWidgets, MAX_LANE_WIDGETS } from '../../shared/widgets';
import '../effects/celebrations.css';
import { authorLabel } from '../../shared/authors';
import { CelebrationContext } from '../effects/useCelebrations';
import { ContextMenuContext } from '../interaction/ContextMenu';
import { boardAllows } from './boardAllows';
import { LaneWidgets, widgetChoices } from './LaneWidgets';
import { laneMenu } from './menus';
import { useBoardAccess } from './roles';
import { ScopeRegistryContext } from './scopes';

/** Which value card is lit (hovered, or pinned by a click on its title): its linked cards stay, the rest dims. */
export interface ValueCardFocus {
  active: string | null;
  hover: (valueCardId: string | null) => void;
  toggle: (valueCardId: string) => void;
}
export const ValueCardFocusContext = createContext<ValueCardFocus>({
  active: null,
  hover: () => {},
  toggle: () => {},
});

interface Props {
  board: Board;
  lane: Lane;
  /** Drawn collapsed: a compact row per value card, no cards. */
  closed: boolean;
  /**
   * Set for a closed lane (folded or unfolded by this viewer): its title folds and unfolds it on a click, and is
   * renamed on a double-click or F2. An unfolded closed lane shows its full value cards and its cards.
   */
  fold?: { expanded: boolean; onToggle: () => void };
  /** Lane positions from `laneTops`, computed once by the caller. */
  tops: LaneTops;
  me: Actor;
  send: (command: Command) => void;
  /** Current viewport zoom, read when a drag starts; screen pixels divided by it are flow pixels. */
  getZoom?: () => number;
  /** Width of the value column; defaults to the board layout (a drag in progress passes its preview). */
  headerWidth?: number;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n: number) => String(n).padStart(2, '0');

/** "28 Oct 21:42", 24-hour local time. */
function formatStamp(iso: string): string {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Share of the target reached, kept between 0 and 1. */
export function progressFraction(target: NonNullable<ValueCard['target']>): number {
  if (!(target.target > 0)) return 0;
  return Math.min(1, Math.max(0, target.current / target.target));
}

const achievedText = (board: Board, stamp: Stamp) =>
  `✓ Achieved by ${authorLabel(board, stamp.by)} · ${formatStamp(stamp.at)}`;

/** Drag on a handle along one axis: calls `onEnd` with the flow-space distance moved. `onMove` previews it. */
export function useAxisDrag(
  axis: 'x' | 'y',
  getZoom: () => number,
  onMove: (delta: number) => void,
  onEnd: (delta: number) => void,
) {
  const start = useRef<{ at: number; zoom: number } | null>(null);
  const at = (e: ReactPointerEvent<HTMLElement>) => (axis === 'x' ? e.clientX : e.clientY);
  return {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      e.stopPropagation();
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      start.current = { at: at(e), zoom: getZoom() || 1 };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      if (start.current) onMove((at(e) - start.current.at) / start.current.zoom);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      if (!start.current) return;
      const delta = (at(e) - start.current.at) / start.current.zoom;
      start.current = null;
      onMove(0);
      onEnd(delta);
    },
    onPointerCancel: () => {
      start.current = null;
      onMove(0);
    },
  };
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, Math.round(v)));

/** Bottom-edge handle that resizes a lane, never cutting off a card; a sibling of the header so it stays out of its scroller. */
export function LaneResizeHandle({
  board,
  lane,
  send,
  getZoom = () => 1,
}: {
  board: Board;
  lane: Lane;
  send: (command: Command) => void;
  getZoom?: () => number;
}) {
  const [dy, setDy] = useState(0);
  const min = minLaneHeight(board, lane.id);
  const drag = useAxisDrag('y', getZoom, setDy, (delta) => {
    const height = clamp(lane.height + delta, min, Number.POSITIVE_INFINITY);
    if (height !== lane.height) send({ type: 'lane.update', laneId: lane.id, patch: { height } });
  });
  const { headerWidth } = boardLayout(board);
  return (
    <>
      <div
        className="lane-resize nodrag nopan"
        data-testid="lane-resize"
        title="Drag to resize the lane"
        style={{ width: headerWidth }}
        {...drag}
      />
      {dy !== 0 && (
        <div
          className="lane-resize-guide"
          style={{ top: Math.max(min, lane.height + dy), width: headerWidth + boardLayout(board).contentWidth }}
        />
      )}
    </>
  );
}

/**
 * A vertical edge handle on a lane that resizes the board layout: the value column (`headerWidth`, 180–600) or the
 * content width shared by all lanes (never cutting off a card or zone). `onPreview` shows the width while dragging
 * and holds it after the release until the board has it (or the change fails), so nothing jumps back; the release
 * sends one `config.update`, so one undo step.
 */
export function LayoutResizeHandle({
  board,
  edge,
  send,
  onPreview,
  getZoom = () => 1,
  shown = boardLayout(board),
}: {
  board: Board;
  edge: 'header' | 'content';
  send: (command: Command, onError?: () => void) => void;
  onPreview: (layout: BoardLayout | null) => void;
  getZoom?: () => number;
  /** The layout on screen (a preview while dragging or saving); the handle sits on its edge. */
  shown?: BoardLayout;
}) {
  const layout = boardLayout(board);
  const next = (delta: number): BoardLayout =>
    edge === 'header'
      ? { ...layout, headerWidth: clamp(layout.headerWidth + delta, MIN_HEADER_WIDTH, MAX_HEADER_WIDTH) }
      : {
          ...layout,
          // A stray card already past the edge only stops narrowing, it never forces a wider board.
          contentWidth: clamp(
            layout.contentWidth + delta,
            Math.min(layout.contentWidth, minContentWidth(board)),
            Number.POSITIVE_INFINITY,
          ),
        };
  const drag = useAxisDrag(
    'x',
    getZoom,
    (delta) => onPreview(delta === 0 ? null : next(delta)),
    (delta) => {
      const target = next(delta);
      if (target.headerWidth === layout.headerWidth && target.contentWidth === layout.contentWidth) return;
      onPreview(target);
      send({ type: 'config.update', patch: { layout: target } }, () => onPreview(null));
    },
  );
  const x = edge === 'header' ? shown.headerWidth : shown.headerWidth + shown.contentWidth;
  return (
    <div
      className="layout-resize nodrag nopan"
      data-testid={edge === 'header' ? 'header-resize' : 'lane-width-resize'}
      title={edge === 'header' ? 'Drag to resize the value column' : 'Drag to resize all lanes'}
      style={{ left: x - 4 }}
      {...drag}
    />
  );
}

/** Lane title, goals, roll-up and tools: the content of the value column (`headerWidth` wide). */
export function LaneHeader({ board, lane, closed, fold, tops, send, getZoom = () => 1, headerWidth }: Props) {
  const [dragDy, setDragDy] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [addingGoal, setAddingGoal] = useState(false);
  const { canWrite } = useBoardAccess(board.id);
  // A type's own board hides what it would refuse: a story map has one lane and no value cards.
  const allowsValueCards = boardAllows(board, 'valueCard.add');
  const allowsLaneReorder = boardAllows(board, 'lane.reorder');
  const allowsLaneDelete = boardAllows(board, 'lane.delete');

  const top = tops.get(lane.id);

  // The right-click menu: Rename starts the title's own inline edit, and the card goes just inside the lane.
  const menu = useContext(ContextMenuContext);
  const registry = useContext(ScopeRegistryContext);
  const [renameRequest, setRenameRequest] = useState(0);

  const reorder = useAxisDrag('y', getZoom, setDragDy, (dy) => {
    if (!top) return;
    const centre = top.top + top.height / 2 + dy;
    const others = board.lanes.filter((l) => l.id !== lane.id);
    // The lane lands before the first other lane whose centre is below where this one's centre ended up.
    let index = others.findIndex((l) => {
      const t = tops.get(l.id);
      return t ? t.top + t.height / 2 > centre : false;
    });
    if (index === -1) index = others.length;
    const ids = others.map((l) => l.id);
    ids.splice(index, 0, lane.id);
    if (ids.some((id, i) => id !== board.lanes[i]?.id)) send({ type: 'lane.reorder', laneIds: ids });
  });
  // One batch, so one ⌘Z undoes the whole tidy (#49).
  const tidy = () => {
    const steps = tidyLanePlan(board, lane.id);
    if (steps.length === 1) send(steps[0]!);
    else if (steps.length > 1) send({ type: 'batch', commands: steps });
  };

  const cardCount = board.cards.filter((c) => c.laneId === lane.id).length;
  const canDelete = cardCount === 0 && lane.valueCards.length === 0 && laneWidgets(board, lane.id).length === 0;
  const rollup = laneRollup(board, lane.id);
  const total = rollup.reduce((s, r) => s + r.count, 0);

  const onContextMenu = (e: React.MouseEvent<HTMLDivElement>) => {
    // The native menu never shows here, and the frame under the header gets no menu of its own for this press.
    e.preventDefault();
    e.stopPropagation();
    if (!menu) return;
    const rect = e.currentTarget.getBoundingClientRect();
    menu.open(
      { x: e.clientX, y: e.clientY },
      `Lane ${lane.title}`,
      laneMenu(
        {
          canWrite,
          allows: (type) => boardAllows(board, type),
          removable: canDelete,
          widgets: laneWidgets(board, lane.id).length < MAX_LANE_WIDGETS ? widgetChoices(lane) : [],
        },
        {
          addWidget: (id) => {
            const choice = widgetChoices(lane).find((c) => c.id === id);
            if (choice) send({ type: 'widget.add', widget: { laneId: lane.id, ...choice.widget } });
          },
          rename: () => setRenameRequest((n) => n + 1),
          // Just inside the lane's content, at the pointer's height: the header itself is not a place for a card.
          newCard: () =>
            registry.get(board.id)?.handlers.newCardAt({ x: rect.right + (CARD_W / 2) * getZoom(), y: e.clientY }),
          remove: () => send({ type: 'lane.delete', laneId: lane.id }),
        },
      ),
    );
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a pointer shortcut to the lane's actions; the title, tools and buttons inside stay the keyboard's way to each of them
    <div
      className={`lane-header nodrag nopan${closed ? ' closed' : ''}`}
      onContextMenu={onContextMenu}
      style={
        {
          width: headerWidth ?? boardLayout(board).headerWidth,
          transform: dragDy ? `translateY(${dragDy}px)` : undefined,
          // The closed-lane row heights come from layout.ts, so the CSS cannot drift from `laneTops`.
          ...(closed && {
            '--collapsed-head-h': `${COLLAPSED_HEAD_H}px`,
            '--collapsed-row-h': `${COLLAPSED_ROW_H}px`,
          }),
        } as CSSProperties
      }
    >
      <div className="lane-head-row">
        {canWrite && allowsLaneReorder && (
          <span
            className="lane-grip"
            data-testid="lane-drag"
            title="Drag to reorder lanes"
            role="img"
            aria-label="Reorder lane"
            {...reorder}
          >
            ⠿
          </span>
        )}
        <InlineText
          className="lane-title"
          testId="lane-title"
          label="Lane title"
          tooltip={
            fold
              ? `${lane.title}\nClick to ${fold.expanded ? 'fold' : 'unfold'}${canWrite ? ' · double-click or F2 to rename' : ''}`
              : undefined
          }
          toggle={fold}
          readOnly={!canWrite}
          editRequest={renameRequest}
          value={lane.title}
          onCommit={(title) => send({ type: 'lane.update', laneId: lane.id, patch: { title } })}
        />
      </div>

      {(allowsValueCards ? lane.valueCards : []).map((vc) =>
        closed ? (
          <CompactValueCard key={vc.id} board={board} lane={lane} vc={vc} send={send} />
        ) : (
          <ValueCardView key={vc.id} board={board} lane={lane} vc={vc} send={send} />
        ),
      )}

      {!closed && (
        <>
          {fold || !canWrite || !allowsValueCards ? null : addingGoal ? (
            <InlineText
              className="vc-add-input"
              label="New value card title"
              value=""
              startEditing
              placeholder="Goal or KPI"
              onCommit={(title) => {
                setAddingGoal(false);
                send({ type: 'valueCard.add', laneId: lane.id, valueCard: { title } });
              }}
              onCancel={() => setAddingGoal(false)}
            />
          ) : (
            <button type="button" className="lane-link" onClick={() => setAddingGoal(true)}>
              + value card
            </button>
          )}
          {total > 0 && (
            <div
              className="rollup"
              data-testid="lane-rollup"
              title={rollup
                .map((r) => `${board.statuses.find((s) => s.id === r.statusId)?.name ?? r.statusId}: ${r.count}`)
                .join(' · ')}
            >
              {rollup.map((r) => (
                <span
                  key={r.statusId}
                  style={{
                    width: `${(r.count / total) * 100}%`,
                    background: board.statuses.find((s) => s.id === r.statusId)?.color ?? '#8a94a6',
                  }}
                />
              ))}
            </div>
          )}
          <LaneWidgets board={board} lane={lane} canWrite={canWrite} send={send} />
          {isReadyToClose(board, lane.id) && (
            <div className="ready-hint" data-testid="ready-to-close">
              <strong>Ready to close?</strong> Mark the goals achieved.
            </div>
          )}
          <div className="lane-tools">
            {canWrite && cardCount > 0 && (
              <button type="button" className="lane-link" onClick={tidy}>
                Tidy up
              </button>
            )}
            {canWrite &&
              allowsLaneDelete &&
              canDelete &&
              (confirmDelete ? (
                <span className="confirm">
                  <button
                    type="button"
                    className="lane-link danger"
                    onClick={() => send({ type: 'lane.delete', laneId: lane.id })}
                  >
                    Yes, delete
                  </button>
                  <button type="button" className="lane-link" onClick={() => setConfirmDelete(false)}>
                    Cancel
                  </button>
                </span>
              ) : (
                <button type="button" className="lane-link" onClick={() => setConfirmDelete(true)}>
                  Delete lane
                </button>
              ))}
          </div>
        </>
      )}
    </div>
  );
}

/** One line per value card in a closed lane (`COLLAPSED_ROW_H` tall): title, who achieved it and Undo achieved. */
function CompactValueCard({
  board,
  lane,
  vc,
  send,
}: {
  board: Board;
  lane: Lane;
  vc: ValueCard;
  send: (command: Command) => void;
}) {
  const { canWrite } = useBoardAccess(board.id);
  const full = vc.achieved ? `${vc.title}\n${achievedText(board, vc.achieved)}` : vc.title;
  return (
    <div className={`vcard-compact${vc.achieved ? ' achieved' : ''}`} data-testid={`vc-${vc.id}`} title={full}>
      <span className="vc-compact-title">{vc.title}</span>
      {vc.achieved && (
        <>
          <span className="vc-compact-stamp">✓ {authorLabel(board, vc.achieved.by)}</span>
          {canWrite && (
            <button
              type="button"
              className="lane-link"
              aria-label={`Undo achieved: ${vc.title}`}
              onClick={() =>
                send({ type: 'valueCard.setAchieved', laneId: lane.id, valueCardId: vc.id, achieved: false })
              }
            >
              Undo achieved
            </button>
          )}
        </>
      )}
    </div>
  );
}

function ValueCardView({
  board,
  lane,
  vc,
  send,
}: {
  board: Board;
  lane: Lane;
  vc: ValueCard;
  send: (command: Command) => void;
}) {
  const celebrating = useContext(CelebrationContext);
  const { canWrite } = useBoardAccess(board.id);
  const focus = useContext(ValueCardFocusContext);
  const linked = allLinkedProgress(board).get(vc.id) ?? null;
  const glowing = celebrating.glowIds.has(vc.id);
  const lingering = glowing && celebrating.closingLaneIds.has(lane.id);
  const [editing, setEditing] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const kpi = vc.target !== null || linked !== null;
  const setAchieved = (achieved: boolean) =>
    send({ type: 'valueCard.setAchieved', laneId: lane.id, valueCardId: vc.id, achieved });

  if (editing) {
    return (
      <ValueCardEditor
        vc={vc}
        onCancel={() => setEditing(false)}
        onSave={(patch) => {
          setEditing(false);
          send({ type: 'valueCard.update', laneId: lane.id, valueCardId: vc.id, patch });
        }}
      />
    );
  }

  return (
    <div
      className={`vcard${kpi ? ' kpi' : ''}${vc.achieved ? ' achieved' : ''}${glowing ? ' sab-glow' : ''}${lingering ? ' long' : ''}${focus.active === vc.id ? ' focused' : ''}`}
      data-testid={`vc-${vc.id}`}
      onPointerEnter={() => focus.hover(vc.id)}
      onPointerLeave={() => focus.hover(null)}
    >
      <b>
        <button
          type="button"
          className="vc-title-btn"
          aria-pressed={focus.active === vc.id}
          title="Click to keep its linked cards lit"
          onClick={() => focus.toggle(vc.id)}
        >
          {vc.title}
        </button>
      </b>
      {linked && (
        <>
          <span data-testid={`vc-linked-${vc.id}`}>
            {linked.done}/{linked.total} cards
          </span>
          <div className="bar">
            <span
              className="vc-bar-fill"
              data-testid={`vc-progress-${vc.id}`}
              style={{ width: `${linked.total > 0 ? Math.round((linked.done / linked.total) * 100) : 0}%` }}
            />
          </div>
        </>
      )}
      {!linked && vc.target && (
        <>
          <span>
            {vc.target.current} → {vc.target.target}
            {vc.target.unit && ` ${vc.target.unit}`}
          </span>
          <div className="bar">
            <span
              className="vc-bar-fill"
              data-testid={`vc-progress-${vc.id}`}
              style={{ width: `${Math.round(progressFraction(vc.target) * 100)}%` }}
            />
          </div>
        </>
      )}
      {vc.achieved && (
        <div className="vc-stamp">
          {achievedText(board, vc.achieved)}{' '}
          {canWrite && (
            <button type="button" className="lane-link" onClick={() => setAchieved(false)}>
              Undo achieved
            </button>
          )}
        </div>
      )}
      {!vc.achieved && canWrite && (
        <div className="vc-actions">
          <button type="button" className="lane-link" onClick={() => setAchieved(true)}>
            Mark achieved
          </button>
          <button type="button" className="lane-link" onClick={() => setEditing(true)}>
            Edit
          </button>
          {confirmRemove ? (
            <span className="confirm">
              <button
                type="button"
                className="lane-link danger"
                onClick={() => send({ type: 'valueCard.remove', laneId: lane.id, valueCardId: vc.id })}
              >
                Yes, remove
              </button>
              <button type="button" className="lane-link" onClick={() => setConfirmRemove(false)}>
                Cancel
              </button>
            </span>
          ) : (
            <button type="button" className="lane-link" onClick={() => setConfirmRemove(true)}>
              Remove
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function ValueCardEditor({
  vc,
  onSave,
  onCancel,
}: {
  vc: ValueCard;
  onSave: (patch: { title?: string; target?: ValueCard['target'] }) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(vc.title);
  const [current, setCurrent] = useState(vc.target ? String(vc.target.current) : '');
  const [target, setTarget] = useState(vc.target ? String(vc.target.target) : '');
  const [unit, setUnit] = useState(vc.target?.unit ?? '');

  const save = () => {
    const patch: { title?: string; target?: ValueCard['target'] } = {};
    if (title.trim() && title.trim() !== vc.title) patch.title = title.trim();
    const nextTarget =
      target.trim() === '' || Number.isNaN(Number(target))
        ? null
        : { current: Number(current) || 0, target: Number(target), unit: unit.trim() };
    if (JSON.stringify(nextTarget) !== JSON.stringify(vc.target)) patch.target = nextTarget;
    if (Object.keys(patch).length === 0) onCancel();
    else onSave(patch);
  };
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) save();
    else if (e.key === 'Escape') onCancel();
  };

  return (
    <fieldset className="vcard editing" aria-label="Edit value card" onKeyDown={keys}>
      <input
        className="vc-input"
        aria-label="Value card title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
      />
      <div className="vc-numbers">
        <input
          className="vc-input"
          aria-label="Current"
          inputMode="decimal"
          value={current}
          onChange={(e) => setCurrent(e.target.value)}
        />
        <span>→</span>
        <input
          className="vc-input"
          aria-label="Target"
          inputMode="decimal"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
        />
        <input className="vc-input" aria-label="Unit" value={unit} onChange={(e) => setUnit(e.target.value)} />
      </div>
      <div className="vc-actions">
        <button type="button" className="lane-link" onClick={save}>
          Save
        </button>
        <button type="button" className="lane-link" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </fieldset>
  );
}

/** About the longest double-click interval an OS allows (macOS and Windows default to 500 ms). */
const FOLD_GUARD_MS = 600;

/** Text that turns into an input on click; Enter or blur commits a changed non-empty value, Esc cancels. */
function InlineText({
  value,
  label,
  className,
  testId,
  placeholder,
  tooltip,
  toggle,
  startEditing = false,
  editRequest = 0,
  readOnly = false,
  onCommit,
  onCancel,
}: {
  value: string;
  label: string;
  className: string;
  testId?: string;
  placeholder?: string;
  /** Overrides the default "Click to edit" tooltip. */
  tooltip?: string;
  /** Makes the text a disclosure toggle: a click (or Enter / Space) toggles, a double-click or F2 edits. */
  toggle?: { expanded: boolean; onToggle: () => void };
  startEditing?: boolean;
  /** Counts up to start editing from outside (a menu entry); the first value is not a request. */
  editRequest?: number;
  /** No renaming: a toggle still toggles, anything else is plain text. */
  readOnly?: boolean;
  onCommit: (value: string) => void;
  onCancel?: () => void;
}) {
  const [editing, setEditing] = useState(startEditing);
  const [draft, setDraft] = useState(value);
  const done = useRef(false);
  const hintId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const stopFoldGuard = useRef<(() => void) | null>(null);
  useEffect(() => () => stopFoldGuard.current?.(), []);
  /**
   * A pointer click that folds a closed lane shrinks its head at once, so the rest of a double-click lands on
   * whatever moved under the pointer: a compact goal's Undo achieved, or the next lane. For the double-click time,
   * window-level capture listeners swallow those clicks (detail 2+) before any handler sees them, and a dblclick
   * there does what it does on the title: undo the fold and rename. Unfolding grows the lane away from the pointer
   * and the keyboard never double-clicks, so neither needs this.
   */
  const guardFold = (onToggle: () => void) => {
    stopFoldGuard.current?.();
    const onTitle = (e: MouseEvent) => !!buttonRef.current?.contains(e.target as Node);
    const swallow = (e: MouseEvent) => {
      e.stopPropagation();
      e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      if (e.detail >= 2 && !onTitle(e)) swallow(e);
    };
    const onDoubleClick = (e: MouseEvent) => {
      if (onTitle(e)) return; // the title's own handler
      swallow(e);
      onToggle();
      startEdit();
    };
    const stop = () => {
      clearTimeout(timer);
      window.removeEventListener('click', onClick, true);
      window.removeEventListener('dblclick', onDoubleClick, true);
      stopFoldGuard.current = null;
    };
    window.addEventListener('click', onClick, true);
    window.addEventListener('dblclick', onDoubleClick, true);
    const timer = setTimeout(stop, FOLD_GUARD_MS);
    stopFoldGuard.current = stop;
  };
  const startEdit = () => {
    if (readOnly) return;
    stopFoldGuard.current?.();
    done.current = false;
    setDraft(value);
    setEditing(true);
  };
  const finish = (commit: boolean) => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    const next = draft.trim();
    if (commit && next && next !== value) onCommit(next);
    else onCancel?.();
  };
  const seenRequest = useRef(editRequest);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new request starts the edit
  useEffect(() => {
    if (editRequest === seenRequest.current) return;
    seenRequest.current = editRequest;
    startEdit();
  }, [editRequest]);
  if (!editing && readOnly && !toggle) {
    return (
      <span className={`${className} inline-text`} data-testid={testId}>
        <span className="lane-title-text">{value}</span>
      </span>
    );
  }
  if (!editing) {
    const button = (
      <button
        ref={buttonRef}
        type="button"
        className={`${className} inline-text`}
        data-testid={testId}
        title={tooltip ?? 'Click to edit'}
        aria-expanded={toggle?.expanded}
        aria-keyshortcuts={toggle && !readOnly ? 'F2' : undefined}
        aria-describedby={toggle && !readOnly ? hintId : undefined}
        onClick={(e) => {
          if (!toggle) {
            startEdit();
            return;
          }
          // The first click toggles at once (as do Enter and Space, detail 0); the second click of a double-click
          // does nothing, and the dblclick then undoes the first click's toggle. No timer, so a double-click of any
          // speed the OS counts as one renames without folding, and a click never waits.
          if (e.detail > 1) return;
          if (e.detail === 1 && toggle.expanded) guardFold(toggle.onToggle);
          toggle.onToggle();
        }}
        onDoubleClick={
          toggle
            ? () => {
                toggle.onToggle();
                startEdit();
              }
            : undefined
        }
        onKeyDown={
          toggle
            ? (e) => {
                if (e.key !== 'F2') return;
                e.preventDefault();
                startEdit();
              }
            : undefined
        }
      >
        {toggle && (
          <span className="lane-chevron" aria-hidden="true">
            {toggle.expanded ? '▾' : '▸'}
          </span>
        )}
        <span className="lane-title-text">{value}</span>
      </button>
    );
    if (!toggle) return button;
    // Outside the button, so it describes it without joining its name.
    return (
      <>
        {button}
        {!readOnly && (
          <span id={hintId} className="visually-hidden">
            Double-click or F2 to rename
          </span>
        )}
      </>
    );
  }
  return (
    <input
      className={className}
      aria-label={label}
      placeholder={placeholder}
      value={draft}
      // biome-ignore lint/a11y/noAutofocus: the user just asked to edit this text
      autoFocus
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      }}
    />
  );
}
