import { useCallback, useState } from 'react';
import { groupsOf } from '../../shared/cardGroups';
import { EMPTY_FILTER } from '../../shared/defaults';
import { NO_OWNER, NO_ZONE, normalizeFilter } from '../../shared/filters';
import type { Baseline, Board, FilterState, Id, Priority } from '../../shared/types';

export interface FilterPrefs {
  filter: FilterState;
  baseline: Baseline;
}

const DEFAULT_BASELINE: Baseline = { kind: 'lastCheckIn' };
const storageKey = (boardId: Id) => `sab.filter.${boardId}`;

function load(boardId: Id): FilterPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey(boardId)) ?? 'null') as Partial<FilterPrefs> | null;
    const baseline = raw?.baseline;
    return {
      filter: normalizeFilter(raw?.filter),
      baseline: baseline?.kind === 'window' && Number.isFinite(baseline.hours) ? baseline : DEFAULT_BASELINE,
    };
  } catch {
    return { filter: EMPTY_FILTER, baseline: DEFAULT_BASELINE };
  }
}

/** Filter and baseline of one board, kept in localStorage (a per-viewer convenience: it works without it). */
export function useFilterPrefs(boardId: Id) {
  const [prefs, setPrefs] = useState(() => load(boardId));
  const update = useCallback(
    (patch: Partial<FilterPrefs>) =>
      setPrefs((prev) => {
        const next = { ...prev, ...patch };
        try {
          localStorage.setItem(storageKey(boardId), JSON.stringify(next));
        } catch {
          // storage blocked or full: the filter still works for this session
        }
        return next;
      }),
    [boardId],
  );
  return {
    ...prefs,
    setFilter: useCallback((filter: FilterState) => update({ filter }), [update]),
    setBaseline: useCallback((baseline: Baseline) => update({ baseline }), [update]),
  };
}

/** Number of filters in effect, for the toggle button. */
export function activeFilterCount(f: FilterState): number {
  return (
    (f.hiddenStatusIds.length > 0 ? 1 : 0) +
    (f.hiddenTypeIds.length > 0 ? 1 : 0) +
    (f.priorities ? 1 : 0) +
    (f.ownerIds ? 1 : 0) +
    (f.laneIds ? 1 : 0) +
    (f.zoneIds ? 1 : 0) +
    (f.provenance ? 1 : 0) +
    (f.hiddenRelationTypeIds.length > 0 ? 1 : 0) +
    (f.changedOnly ? 1 : 0) +
    (f.blockedOnly ? 1 : 0) +
    (f.groups ? 1 : 0)
  );
}

const toggle = <T,>(list: T[], v: T): T[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

/** Toggle `v` in an "only these" list where null means everything; selecting everything again returns to null. */
function toggleOnly<T>(current: T[] | null, all: T[], v: T): T[] | null {
  const next = toggle(current ?? all, v);
  return all.every((x) => next.includes(x)) ? null : next;
}

/** A filter chip is struck through when off; a switch chip is highlighted when on. */
function Chip({ on, onClick, children, sw }: { on: boolean; onClick: () => void; children: string; sw?: boolean }) {
  const cls = sw ? (on ? ' active' : '') : on ? '' : ' off';
  return (
    <button type="button" className={`chip${cls}`} aria-pressed={on} onClick={onClick}>
      {children}
    </button>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset legend cannot sit inline with the chips
    <div className="chip-group" role="group" aria-label={label}>
      <span className="chip-label">{label}</span>
      {children}
    </div>
  );
}

const PRIORITIES: Priority[] = [1, 2, 3, 4, null];
const PROVENANCE: { id: 'person' | 'request' | 'self'; label: string }[] = [
  { id: 'person', label: 'Person' },
  { id: 'request', label: 'Agent on request' },
  { id: 'self', label: 'Agent self-initiated' },
];
const BASELINES: { value: string; label: string; baseline: Baseline }[] = [
  { value: 'lastCheckIn', label: 'Last check-in', baseline: { kind: 'lastCheckIn' } },
  { value: 'window:24', label: 'Last 24 h', baseline: { kind: 'window', hours: 24 } },
  { value: 'window:168', label: 'Last 7 days', baseline: { kind: 'window', hours: 168 } },
];
const baselineValue = (b: Baseline) => (b.kind === 'lastCheckIn' ? 'lastCheckIn' : `window:${b.hours}`);

interface Props {
  board: Board;
  filter: FilterState;
  onFilter: (filter: FilterState) => void;
  baseline: Baseline;
  onBaseline: (baseline: Baseline) => void;
}

/** Stackable filters as chips; a struck-through chip is hidden (or, for "only" groups, not selected). */
export function FilterBar({ board, filter, onFilter, baseline, onBaseline }: Props) {
  const set = (patch: Partial<FilterState>) => onFilter({ ...filter, ...patch });
  const ids = <T extends { id: Id }>(list: T[]) => list.map((x) => x.id);
  // Cards without an owner or column get their own chip, so turning off one value never hides them by accident.
  const owners = [...board.people, ...board.agents, { id: NO_OWNER, name: 'Nobody' }];
  const zones = [...board.zones.map((z) => ({ id: z.id, name: z.name })), { id: NO_ZONE, name: 'No column' }];
  const groups = groupsOf(board);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset legend cannot sit inline with the chips
    <div className="filterbar" role="group" aria-label="Filters">
      <Group label="Status">
        {board.statuses.map((s) => (
          <Chip
            key={s.id}
            on={!filter.hiddenStatusIds.includes(s.id)}
            onClick={() => set({ hiddenStatusIds: toggle(filter.hiddenStatusIds, s.id) })}
          >
            {s.name}
          </Chip>
        ))}
      </Group>
      <Group label="Type">
        {board.types.map((t) => (
          <Chip
            key={t.id}
            on={!filter.hiddenTypeIds.includes(t.id)}
            onClick={() => set({ hiddenTypeIds: toggle(filter.hiddenTypeIds, t.id) })}
          >
            {t.name}
          </Chip>
        ))}
      </Group>
      <Group label="Priority">
        {PRIORITIES.map((p) => (
          <Chip
            key={p ?? 'none'}
            on={!filter.priorities || filter.priorities.includes(p)}
            onClick={() => set({ priorities: toggleOnly(filter.priorities, PRIORITIES, p) })}
          >
            {p === null ? 'None' : `P${p}`}
          </Chip>
        ))}
      </Group>
      <Group label="Owner">
        {owners.map((o) => (
          <Chip
            key={o.id}
            on={!filter.ownerIds || filter.ownerIds.includes(o.id)}
            onClick={() => set({ ownerIds: toggleOnly(filter.ownerIds, ids(owners), o.id) })}
          >
            {o.name}
          </Chip>
        ))}
      </Group>
      <Group label="Lane">
        {board.lanes.map((l) => (
          <Chip
            key={l.id}
            on={!filter.laneIds || filter.laneIds.includes(l.id)}
            onClick={() => set({ laneIds: toggleOnly(filter.laneIds, ids(board.lanes), l.id) })}
          >
            {l.title}
          </Chip>
        ))}
      </Group>
      <Group label="Column">
        {zones.map((z) => (
          <Chip
            key={z.id}
            on={!filter.zoneIds || filter.zoneIds.includes(z.id)}
            onClick={() => set({ zoneIds: toggleOnly(filter.zoneIds, ids(zones), z.id) })}
          >
            {z.name}
          </Chip>
        ))}
      </Group>
      {groups.length > 0 && (
        <Group label="Group">
          {[...groups, ''].map((g) => (
            <Chip
              key={g || 'none'}
              on={!filter.groups || filter.groups.includes(g)}
              onClick={() => set({ groups: toggleOnly(filter.groups ?? null, [...groups, ''], g) })}
            >
              {g || 'No group'}
            </Chip>
          ))}
        </Group>
      )}
      <Group label="Created by">
        {PROVENANCE.map((p) => (
          <Chip
            key={p.id}
            on={!filter.provenance || filter.provenance.includes(p.id)}
            onClick={() =>
              set({
                provenance: toggleOnly(
                  filter.provenance,
                  PROVENANCE.map((x) => x.id),
                  p.id,
                ),
              })
            }
          >
            {p.label}
          </Chip>
        ))}
      </Group>
      <Group label="Relations">
        {board.relationTypes.map((r) => (
          <Chip
            key={r.id}
            on={!filter.hiddenRelationTypeIds.includes(r.id)}
            onClick={() => set({ hiddenRelationTypeIds: toggle(filter.hiddenRelationTypeIds, r.id) })}
          >
            {r.name}
          </Chip>
        ))}
      </Group>
      <Group label="Blocks">
        <Chip sw on={filter.blockedOnly === true} onClick={() => set({ blockedOnly: !filter.blockedOnly })}>
          Impacted by a block
        </Chip>
      </Group>
      <Group label="Changed">
        <Chip sw on={filter.changedOnly} onClick={() => set({ changedOnly: !filter.changedOnly })}>
          Changed only
        </Chip>
        <select
          aria-label="Changed since"
          value={baselineValue(baseline)}
          onChange={(e) => {
            const next = BASELINES.find((b) => b.value === e.target.value);
            if (next) onBaseline(next.baseline);
          }}
        >
          {BASELINES.map((b) => (
            <option key={b.value} value={b.value}>
              {b.label}
            </option>
          ))}
        </select>
      </Group>
      <Group label="Filtered cards">
        <Chip sw on={filter.mode === 'hide'} onClick={() => set({ mode: 'hide' })}>
          Hide
        </Chip>
        <Chip sw on={filter.mode === 'dim'} onClick={() => set({ mode: 'dim' })}>
          Dim
        </Chip>
      </Group>
    </div>
  );
}
