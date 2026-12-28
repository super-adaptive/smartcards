import { useEffect, useMemo, useRef, useState } from 'react';
import { type BurndownBars, burndownBars, type TrendLine } from '../../shared/burndown';
import type { Burnup, BurnupPoint, BurnupScope } from '../../shared/burnup';
import type { Board, Command, Id, Lane } from '../../shared/types';
import {
  CHART_KINDS,
  DEFAULT_WEEKS,
  laneWidgets,
  MAX_LANE_WIDGETS,
  MAX_WEEKS,
  MAX_WIDGET_TITLE,
  WIDGET_KIND_NAMES,
  type Widget,
  type WidgetKind,
} from '../../shared/widgets';
import { errorText, fetchBurnup } from '../api';
import { boardAllows } from './boardAllows';
import './LaneWidgets.css';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "3 Dec": a day is all an estimate can promise. */
export const formatDay = (iso: string) => {
  const d = new Date(iso);
  return `${d.getDate()} ${MONTHS[d.getMonth()]}`;
};

const goalOf = (board: Board, id: Id | undefined) =>
  id === undefined ? undefined : board.lanes.flatMap((l) => l.valueCards).find((v) => v.id === id);

/** What a widget is called: its own title, else (a chart) its goal's or its lane's title, else its kind. */
export function widgetTitle(board: Board, widget: Widget): string {
  if (widget.title) return widget.title;
  const name = WIDGET_KIND_NAMES[widget.kind];
  if (!CHART_KINDS.includes(widget.kind)) return name;
  const of =
    widget.valueCardId === undefined
      ? board.lanes.find((l) => l.id === widget.laneId)?.title
      : goalOf(board, widget.valueCardId)?.title;
  return of ? `${name} · ${of}` : name;
}

/** The widgets that can be added to a lane, for the lane menu: cards per status, then each chart of the lane and per goal. */
export function widgetChoices(lane: Lane): { id: string; label: string; widget: Omit<Widget, 'id' | 'laneId'> }[] {
  return [
    { id: 'statusCounts', label: WIDGET_KIND_NAMES.statusCounts, widget: { kind: 'statusCounts' } },
    ...CHART_KINDS.flatMap((kind) => [
      { id: `${kind}-lane`, label: `${WIDGET_KIND_NAMES[kind]} · whole lane`, widget: { kind } },
      ...lane.valueCards.map((v) => ({
        id: `${kind}-${v.id}`,
        label: `${WIDGET_KIND_NAMES[kind]} · ${v.title}`,
        widget: { kind, valueCardId: v.id },
      })),
    ]),
  ];
}

interface Props {
  board: Board;
  lane: Lane;
  canWrite: boolean;
  send: (command: Command) => void;
}

/** A lane's widgets, under its goals in the lane header (Close and Mid only: the Far layer draws no headers). */
export function LaneWidgets({ board, lane, canWrite, send }: Props) {
  const widgets = laneWidgets(board, lane.id);
  const [adding, setAdding] = useState(false);
  const writable = canWrite && boardAllows(board, 'widget.add');
  if (widgets.length === 0 && !writable) return null;
  return (
    <div className="lane-widgets" data-testid={`lane-widgets-${lane.id}`}>
      {widgets.map((w, i) => (
        <WidgetView
          key={w.id}
          board={board}
          lane={lane}
          widget={w}
          canWrite={writable}
          send={send}
          first={i === 0}
          last={i === widgets.length - 1}
        />
      ))}
      {writable &&
        widgets.length < MAX_LANE_WIDGETS &&
        (adding ? (
          <WidgetForm
            board={board}
            lane={lane}
            onCancel={() => setAdding(false)}
            onSave={(widget) => {
              setAdding(false);
              send({ type: 'widget.add', widget: { laneId: lane.id, ...widget } });
            }}
          />
        ) : (
          <button type="button" className="lane-link" onClick={() => setAdding(true)}>
            + widget
          </button>
        ))}
    </div>
  );
}

function WidgetView({
  board,
  lane,
  widget,
  canWrite,
  send,
  first,
  last,
}: {
  board: Board;
  lane: Lane;
  widget: Widget;
  canWrite: boolean;
  send: (command: Command) => void;
  first: boolean;
  last: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const title = widgetTitle(board, widget);
  const index = laneWidgets(board, lane.id).indexOf(widget);
  const move = (step: -1 | 1) =>
    send({ type: 'widget.move', widgetId: widget.id, laneId: lane.id, index: index + step });
  if (editing) {
    return (
      <WidgetForm
        board={board}
        lane={lane}
        widget={widget}
        onCancel={() => setEditing(false)}
        onSave={(next) => {
          setEditing(false);
          const patch: Record<string, unknown> = {};
          if ((next.title ?? null) !== (widget.title ?? null)) patch.title = next.title ?? null;
          if (CHART_KINDS.includes(next.kind) && next.valueCardId !== widget.valueCardId)
            patch.valueCardId = next.valueCardId ?? null;
          if ((next.weeks ?? null) !== (widget.weeks ?? null)) patch.weeks = next.weeks ?? null;
          if (Object.keys(patch).length) send({ type: 'widget.update', widgetId: widget.id, patch });
        }}
      />
    );
  }
  return (
    <section className="lane-widget" data-testid={`widget-${widget.id}`} aria-label={title}>
      <div className="lw-head">
        <span className="lw-title" title={title}>
          {title}
        </span>
        {canWrite && (
          <span className="lw-tools">
            {!first && (
              <button type="button" aria-label="Move widget up" title="Move up" onClick={() => move(-1)}>
                ↑
              </button>
            )}
            {!last && (
              <button type="button" aria-label="Move widget down" title="Move down" onClick={() => move(1)}>
                ↓
              </button>
            )}
            <button type="button" aria-label="Edit widget" title="Edit" onClick={() => setEditing(true)}>
              ✎
            </button>
            <button
              type="button"
              aria-label="Remove widget"
              title="Remove (⌘Z undoes)"
              onClick={() => send({ type: 'widget.remove', widgetId: widget.id })}
            >
              ✕
            </button>
          </span>
        )}
      </div>
      {widget.kind === 'statusCounts' ? (
        <StatusCounts board={board} laneId={lane.id} />
      ) : (
        <ChartWidget board={board} widget={widget} />
      )}
    </section>
  );
}

/** W1: the lane's cards per status, in status order; linked clones are not counted (the card lives elsewhere). */
export function StatusCounts({ board, laneId }: { board: Board; laneId: Id }) {
  const counts = useMemo(() => {
    const per = new Map<Id, number>();
    for (const c of board.cards) if (c.laneId === laneId) per.set(c.statusId, (per.get(c.statusId) ?? 0) + 1);
    return board.statuses.filter((s) => per.has(s.id)).map((s) => ({ status: s, count: per.get(s.id)! }));
  }, [board.cards, board.statuses, laneId]);
  if (counts.length === 0) return <p className="lw-note">No cards</p>;
  return (
    <ul className="lw-counts">
      {counts.map(({ status, count }) => (
        <li key={status.id} data-testid={`widget-count-${status.id}`}>
          <span className="lw-dot" style={{ background: status.color }} aria-hidden="true" />
          <span className="lw-name">{status.name}</span>
          <b>{count}</b>
        </li>
      ))}
    </ul>
  );
}

type Fetched = { status: 'loading' } | { status: 'error'; message: string } | { status: 'ready'; data: Burnup };

/**
 * A goal's or the lane's burn-up from the server, fetched on mount and again when the board moves (at most once a
 * second): the burn-up draws it, the burn-down derives its bars from it.
 */
function ChartWidget({ board, widget }: { board: Board; widget: Widget }) {
  const [state, setState] = useState<Fetched>({ status: 'loading' });
  const last = useRef(0);
  const { id: boardId, version } = board;
  const { valueCardId, laneId, weeks } = widget;
  const exists = valueCardId === undefined || goalOf(board, valueCardId) !== undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the refetch trigger
  useEffect(() => {
    if (!exists) return;
    let live = true;
    const wait = Math.max(0, last.current + 1000 - Date.now());
    const scope: BurnupScope = valueCardId === undefined ? { laneId } : { valueCardId };
    const timer = setTimeout(() => {
      last.current = Date.now();
      fetchBurnup(boardId, scope, weeks).then(
        (data) => live && setState({ status: 'ready', data }),
        (e) => live && setState({ status: 'error', message: errorText(e) }),
      );
    }, wait);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [boardId, valueCardId, laneId, weeks, version, exists]);
  if (!exists) return <p className="lw-note">Goal removed</p>;
  if (state.status === 'loading') return <p className="lw-note">Loading…</p>;
  if (state.status === 'error') return <p className="lw-note error">{state.message}</p>;
  if (widget.kind === 'burndown') return <BurndownView data={state.data} />;
  return <BurnupView data={state.data} weeks={weeks ?? DEFAULT_WEEKS} />;
}

/** The burn-down bars and their read-out, derived from a burn-up; pure, so it is tested without a server. */
export function BurndownView({ data }: { data: Burnup }) {
  const bars = useMemo(() => burndownBars(data), [data]);
  if (bars.status === 'empty') {
    return <p className="lw-note">{data.valueCardId === null ? 'No cards yet' : 'No linked cards yet'}</p>;
  }
  const verdict = {
    done: 'All done',
    estimate: `Done around ${formatDay(`${bars.estimate}T12:00:00.000Z`)}`,
    'no-end': 'No end in sight: scope grows as fast as work gets done',
    stalled: `No estimate: nothing done in ${bars.fitDays} days`,
    'too-short': 'No estimate yet: less than two days of history',
  }[bars.status];
  const added = bars.added < 0 ? `−${-bars.added}` : `+${bars.added}`;
  return (
    <div className="lw-burnup">
      <BurndownChart bars={bars} />
      <p className="lw-line" data-testid="widget-left">
        <b>{bars.remaining}</b> left · {added} added since day one
      </p>
      <p className="lw-line" data-testid="widget-estimate">
        {verdict}
      </p>
    </div>
  );
}

function BurndownChart({ bars }: { bars: BurndownBars }) {
  const { days, top, bottom, estimate } = bars;
  const n = days.length;
  // The lines run on to their crossing, at most as far again as the bars, so the bars stay readable.
  const crossing = estimate
    ? (Date.parse(`${estimate}T00:00:00.000Z`) - Date.parse(`${days[0]!.day}T00:00:00.000Z`)) / 864e5
    : n - 1;
  const xEnd = Math.min(Math.max(crossing, n - 1), 2 * n);
  const ends = [top, bottom].filter((l) => l !== null).flatMap((l) => [l.intercept, l.intercept + l.slope * xEnd]);
  const hi = Math.max(1, ...days.map((d) => d.top), ...ends);
  const lo = Math.min(0, ...days.map((d) => d.bottom), ...ends);
  const slot = (W - 2 * PAD) / (xEnd + 1);
  const x = (i: number) => PAD + (i + 0.5) * slot;
  const y = (v: number) => PAD + ((hi - v) / (hi - lo)) * (H - 2 * PAD);
  const line = (l: TrendLine, key: string) => (
    <line
      key={key}
      className="lw-trend"
      x1={x(0).toFixed(1)}
      y1={y(l.intercept).toFixed(1)}
      x2={x(xEnd).toFixed(1)}
      y2={y(l.intercept + l.slope * xEnd).toFixed(1)}
    />
  );
  return (
    <svg className="lw-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Burn-down chart">
      <line className="lw-axis" x1={PAD} y1={y(0)} x2={W - PAD} y2={y(0)} />
      {days.map((d, i) => (
        <rect
          key={d.day}
          className="lw-bar"
          x={(x(i) - slot * 0.35).toFixed(1)}
          width={(slot * 0.7).toFixed(1)}
          y={y(d.top).toFixed(1)}
          height={Math.max(0, y(d.bottom) - y(d.top)).toFixed(1)}
        />
      ))}
      {top && line(top, 'top')}
      {bottom && line(bottom, 'bottom')}
    </svg>
  );
}

/** The chart and its read-out; pure, so it is tested without a server. */
export function BurnupView({ data, weeks }: { data: Burnup; weeks: number }) {
  if (data.points.length === 0) {
    return <p className="lw-note">{data.valueCardId === null ? 'No cards yet' : 'No linked cards yet'}</p>;
  }
  const { remaining, scope, done, estimate } = data;
  const verdict =
    remaining === 0
      ? 'All done'
      : estimate
        ? `Done around ${formatDay(estimate.at)} (${formatDay(estimate.earliest)} – ${
            estimate.latest ? formatDay(estimate.latest) : 'or later'
          })`
        : `No estimate: nothing done in ${data.weekly.length === 1 ? 'a week' : `${data.weekly.length} weeks`}`;
  return (
    <div className="lw-burnup">
      <BurnupChart data={data} />
      <p className="lw-line" data-testid="widget-done">
        <b>{done}</b> of {scope} done
      </p>
      <p className="lw-line" data-testid="widget-velocity">
        {data.velocity.toFixed(1)} a week · last {data.weekly.length < weeks ? data.weekly.length : weeks} wk
        {data.added || data.removed ? ` · scope +${data.added} −${data.removed}` : ''}
      </p>
      <p className="lw-line" data-testid="widget-estimate">
        {verdict}
      </p>
    </div>
  );
}

const W = 200;
const H = 64;
const PAD = 2;

function BurnupChart({ data }: { data: Burnup }) {
  const t0 = Date.parse(data.points[0]!.at);
  const now = Date.parse(data.now);
  // The projection may reach past now; never more than as far again as the history, so the past stays readable.
  const end = data.estimate ? Math.min(Date.parse(data.estimate.at), now + Math.max(now - t0, 7 * 864e5)) : now;
  const t1 = Math.max(end, t0 + 1);
  const top = Math.max(1, ...data.points.map((p) => p.scope));
  const x = (t: number) => PAD + ((t - t0) / (t1 - t0)) * (W - 2 * PAD);
  const y = (v: number) => PAD + (1 - v / top) * (H - 2 * PAD);
  const steps = (value: (p: BurnupPoint) => number) =>
    data.points
      .map((p, i) => {
        const px = x(Date.parse(p.at)).toFixed(1);
        const prev = i > 0 ? y(value(data.points[i - 1]!)).toFixed(1) : null;
        return `${prev === null ? '' : `${px},${prev} `}${px},${y(value(p)).toFixed(1)}`;
      })
      .join(' ');
  // Done climbs towards the scope line; the projection runs from today's done to the scope at the estimate.
  const projected =
    data.estimate && data.remaining > 0
      ? `${x(now).toFixed(1)},${y(data.done).toFixed(1)} ${x(Date.parse(data.estimate.at)).toFixed(1)},${y(data.scope).toFixed(1)}`
      : null;
  return (
    <svg className="lw-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Burn-up chart">
      <line className="lw-axis" x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} />
      <polyline className="lw-scope" points={steps((p) => p.scope)} />
      <polyline className="lw-done" points={steps((p) => p.scope - p.remaining)} />
      {projected && <polyline className="lw-projection" points={projected} />}
    </svg>
  );
}

/** Adds or edits one widget: the kind (on add), its scope (the lane or a goal) and weeks for a burn-up, and a title. */
function WidgetForm({
  board,
  lane,
  widget,
  onSave,
  onCancel,
}: {
  board: Board;
  lane: Lane;
  widget?: Widget;
  onSave: (w: { kind: WidgetKind; title?: string; valueCardId?: Id; weeks?: number }) => void;
  onCancel: () => void;
}) {
  const goals = lane.valueCards;
  const [kind, setKind] = useState<WidgetKind>(widget?.kind ?? 'statusCounts');
  const [title, setTitle] = useState(widget?.title ?? '');
  // '' is the whole lane.
  const [goal, setGoal] = useState<Id>(widget?.valueCardId ?? '');
  const [weeks, setWeeks] = useState(String(widget?.weeks ?? DEFAULT_WEEKS));
  const burn = CHART_KINDS.includes(kind);
  const n = Number(weeks);
  const weeksOk = Number.isInteger(n) && n >= 1 && n <= MAX_WEEKS;
  const ready = !burn || weeksOk;
  const save = () => {
    if (!ready) return;
    onSave({
      kind,
      ...(title.trim() && { title: title.trim() }),
      ...(burn && goal !== '' && { valueCardId: goal }),
      ...(burn && n !== DEFAULT_WEEKS && { weeks: n }),
    });
  };
  // Goals of other lanes are never offered; a goal that is gone stays as it is until another is picked.
  const known = goal === '' || goalOf(board, goal) !== undefined;
  return (
    <fieldset
      className="lane-widget editing"
      aria-label={widget ? 'Edit widget' : 'New widget'}
      onKeyDown={(e) => {
        if (e.key === 'Escape') onCancel();
        if (e.key === 'Enter') save();
      }}
    >
      {!widget && (
        <label className="lw-field">
          Kind
          <select aria-label="Widget kind" value={kind} onChange={(e) => setKind(e.target.value as WidgetKind)}>
            <option value="statusCounts">{WIDGET_KIND_NAMES.statusCounts}</option>
            <option value="burnup">{WIDGET_KIND_NAMES.burnup}</option>
            <option value="burndown">{WIDGET_KIND_NAMES.burndown}</option>
          </select>
        </label>
      )}
      {burn && (
        <>
          <label className="lw-field">
            Of
            <select aria-label="Widget scope" value={goal} onChange={(e) => setGoal(e.target.value)}>
              <option value="">Whole lane</option>
              {!known && <option value={goal}>Goal removed</option>}
              {goals.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.title}
                </option>
              ))}
            </select>
          </label>
          <label className="lw-field">
            Weeks
            <input
              aria-label="Velocity weeks"
              type="number"
              min={1}
              max={MAX_WEEKS}
              value={weeks}
              onChange={(e) => setWeeks(e.target.value)}
            />
          </label>
        </>
      )}
      <label className="lw-field">
        Title
        <input
          aria-label="Widget title"
          maxLength={MAX_WIDGET_TITLE}
          placeholder="Optional"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <div className="lw-actions">
        <button type="button" className="lane-link" disabled={!ready} onClick={save}>
          {widget ? 'Save' : 'Add'}
        </button>
        <button type="button" className="lane-link" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </fieldset>
  );
}
