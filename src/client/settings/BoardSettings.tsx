import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';
import { RELATION_DEPENDENCIES, relationBlocks, relationDependency, statusBlocks } from '../../shared/blocking';
import { boardTypeOf } from '../../shared/boardTypes/registry';
import { COLUMN_TINTS, COMMON_COLUMN_ICONS, type ColumnTint, NEW_COLUMN_W } from '../../shared/columns';
import { type IncomingLinks, incomingLinksOf, inverseNameOf } from '../../shared/links';
import { initialsOf } from '../../shared/people';
import type {
  AgentDef,
  Board,
  CardTypeDef,
  Command,
  FieldDef,
  FieldKind,
  Id,
  Person,
  RelationDependency,
  RelationTypeDef,
  StatusDef,
  StatusRole,
  ZoneDef,
} from '../../shared/types';
import { validateBoard } from '../../shared/validate';
import { errorText } from '../api';
import { boardAllows } from '../canvas/boardAllows';
import { Cross } from '../canvas/CardEditor';
import { useCardTypes } from '../cardTypes/useCardTypes';
import '../canvas/CardModal.css';
import { useModal } from '../canvas/useModal';
import './BoardSettings.css';
import { RolesContext } from '../canvas/roles';
import { BoardAccessSection } from './BoardAccessSection';
import { SaveAsTemplate } from './SaveAsTemplate';
import { TrackerSection } from './TrackerSection';

interface Props {
  board: Board;
  /** Sends an undoable command; rejects with the server's message (an ApiError) when refused. */
  exec: (command: Command) => Promise<unknown>;
  onClose: () => void;
  /** Focused when the dialog closes (the Settings button); defaults to whatever had focus on open. */
  returnFocus?: () => HTMLElement | null | undefined;
  /** The section it opens on (the frame menu's "Access…" opens on Access); Statuses by default. */
  initialSection?: SectionId;
}

type Patch = Extract<Command, { type: 'config.update' }>['patch'];

const ROLES: StatusRole[] = ['open', 'attention', 'done', 'dropped'];
const FIELD_KINDS: FieldKind[] = ['text', 'longtext', 'link', 'date', 'number', 'person'];
const LINES: RelationTypeDef['line'][] = ['solid', 'dashed', 'dotted'];
const DEPENDENCY_LABELS: Record<RelationDependency, string> = {
  'to-depends': 'Target depends',
  'from-depends': 'Source depends',
  none: 'No direction',
};
const KEY_CANDIDATES = [...'1234567890abcdefghijklmnopqrstuvwxyz'];
const NEUTRAL = '#8a94a6';

/** Lowercase a-z0-9- slug of the name, made unique among the taken ids. Existing ids are never rewritten. */
export function slugId(name: string, taken: Iterable<Id>, prefix = ''): Id {
  const used = new Set(taken);
  const base =
    prefix +
    (name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'item');
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/**
 * Local copy of one tab's data. It follows the board while untouched; once the user has edited it, board changes
 * from others leave the draft alone (and a failed save keeps it).
 */
function useDraft<T>(value: T) {
  const key = JSON.stringify(value);
  const [state, setState] = useState({ base: key, draft: value });
  let { draft } = state;
  if (state.base !== key) {
    // Follow the board in this same render, so a clean draft never reads as dirty for a frame.
    if (JSON.stringify(draft) === state.base) draft = JSON.parse(key) as T;
    setState({ base: key, draft });
  }
  const setDraft = (next: T | ((d: T) => T)) =>
    setState((s) => ({ ...s, draft: typeof next === 'function' ? (next as (d: T) => T)(s.draft) : next }));
  return { draft, setDraft, dirty: JSON.stringify(draft) !== key, reset: () => setDraft(JSON.parse(key) as T) };
}

export type SectionId = (typeof SECTIONS)[number]['id'];

type TabBody = {
  id: SectionId;
  board: Board;
  exec: Props['exec'];
  active: boolean;
  onDirty: (id: SectionId, dirty: boolean) => void;
};

interface TabProps extends TabBody {
  label: string;
  /** One line under the section title. */
  hint: string;
  dirty: boolean;
  reset: () => void;
  /** The whole edited list(s) for this section. */
  patch: Patch;
  /** Problems the board validation does not cover. */
  problems: () => string[];
  children: ReactNode;
}

/**
 * One section: edit freely, Save sends a single config.update with the whole list, Revert drops the edit. Refusals
 * show inline and keep the edit.
 */
function TabPanel({
  id,
  label,
  hint,
  active,
  board,
  exec,
  dirty,
  reset,
  onDirty,
  patch,
  problems,
  children,
}: TabProps) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => onDirty(id, dirty), [id, dirty, onDirty]);
  const save = async () => {
    // Cards and relations are left out: what the edit orphans there gets the server's own, clearer 409.
    const local = [...problems(), ...validateBoard({ ...board, ...patch, cards: [], relations: [] })];
    if (local.length) return setError(local.join('; '));
    setError(null);
    setBusy(true);
    try {
      await exec({ type: 'config.update', patch });
    } catch (e) {
      setError(errorText(e as Error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <section role="tabpanel" id={`settings-panel-${id}`} aria-label={label} hidden={!active} className="sd-panel">
      <header className="sd-panel-head">
        <h3>{label}</h3>
        <p>{hint}</p>
      </header>
      <div className="sd-panel-body">{children}</div>
      <footer className="sd-panel-foot">
        {error && (
          <p role="alert" className="sd-error">
            {error}
          </p>
        )}
        <button
          type="button"
          className="cm-btn"
          disabled={!dirty || busy}
          onClick={() => {
            setError(null);
            reset();
          }}
        >
          Revert
        </button>
        <button type="button" className="cm-btn sd-primary" disabled={!dirty || busy} onClick={save}>
          Save {label.toLowerCase()}
        </button>
      </footer>
    </section>
  );
}

interface ListProps<T extends { id: Id; name: string }> {
  noun: string;
  items: T[];
  onChange: (items: T[]) => void;
  /** Builds a new item from the typed name. */
  create: (name: string, items: T[]) => T;
  /** Column labels and grid-template-columns, both covering lead, name, fields, extras and the row actions. */
  head: string[];
  cols: string;
  /** Before the name: a colour swatch, icon or avatar. */
  lead?: (item: T, set: (patch: Partial<T>) => void) => ReactNode;
  fields: (item: T, set: (patch: Partial<T>) => void) => ReactNode;
  /** Extra per-row controls (e.g. the Done radio). */
  rowExtras?: (item: T) => ReactNode;
  onRemove?: (item: T) => void;
  /** Rows whose name the server owns: shown, not editable (removing stays). */
  nameLocked?: (item: T) => boolean;
}

function ListEditor<T extends { id: Id; name: string }>({
  noun,
  items,
  onChange,
  create,
  head,
  cols,
  lead,
  fields,
  rowExtras,
  onRemove,
  nameLocked,
}: ListProps<T>) {
  const [name, setName] = useState('');
  const move = (i: number, by: -1 | 1) => {
    const next = [...items];
    const [item] = next.splice(i, 1);
    next.splice(i + by, 0, item as T);
    onChange(next);
  };
  const add = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onChange([...items, create(trimmed, items)]);
    setName('');
  };
  const set = (item: T) => (p: Partial<T>) => onChange(items.map((x) => (x.id === item.id ? { ...x, ...p } : x)));
  return (
    <div className="sd-list" style={{ '--sd-cols': cols } as CSSProperties}>
      {items.length > 0 && (
        <div className="sd-row sd-row-head" aria-hidden="true">
          {head.map((h, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: fixed column labels, some empty
            <span key={i}>{h}</span>
          ))}
        </div>
      )}
      <ul>
        {items.map((item, i) => (
          <li key={item.id} className="sd-row" data-testid={`${noun}-row-${item.id}`}>
            {lead?.(item, set(item))}
            <input
              aria-label="Name"
              className="sd-name"
              readOnly={nameLocked?.(item)}
              value={item.name}
              onChange={(e) => set(item)({ name: e.target.value } as Partial<T>)}
            />
            {fields(item, set(item))}
            {rowExtras?.(item)}
            <span className="sd-row-actions">
              <button
                type="button"
                className="cm-icon-btn"
                aria-label="Move up"
                title="Move up"
                disabled={i === 0}
                onClick={() => move(i, -1)}
              >
                <Arrow up />
              </button>
              <button
                type="button"
                className="cm-icon-btn"
                aria-label="Move down"
                title="Move down"
                disabled={i === items.length - 1}
                onClick={() => move(i, 1)}
              >
                <Arrow />
              </button>
              <button
                type="button"
                className="cm-icon-btn sd-remove"
                aria-label="Remove"
                title="Remove"
                onClick={() => {
                  onRemove?.(item);
                  onChange(items.filter((x) => x.id !== item.id));
                }}
              >
                <Cross />
              </button>
            </span>
          </li>
        ))}
        {items.length === 0 && <li className="sd-empty">None yet</li>}
      </ul>
      <form
        className="sd-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input
          aria-label={`New ${noun} name`}
          placeholder={`New ${noun}`}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="submit" className="cm-btn" disabled={!name.trim()}>
          Add
        </button>
      </form>
    </div>
  );
}

function Arrow({ up = false }: { up?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true">
      <path d={up ? 'M8 13V3M4 7l4-4 4 4' : 'M8 3v10M4 9l4 4 4-4'} />
    </svg>
  );
}

function Swatch({ color, onChange }: { color: string; onChange: (color: string) => void }) {
  return (
    <input
      aria-label="Colour"
      type="color"
      className="sd-swatch"
      value={color}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

const unnamed = (label: string, items: { name: string }[]) =>
  items.some((i) => i.name.trim() === '') ? [`every ${label} needs a name`] : [];

const ACTIONS = '92px';

function StatusesTab(props: TabBody) {
  const { board } = props;
  const { draft, setDraft, dirty, reset } = useDraft({ statuses: board.statuses, doneStatusId: board.doneStatusId });
  const set = (statuses: StatusDef[]) => setDraft((d) => ({ ...d, statuses }));
  return (
    <TabPanel
      {...props}
      label="Statuses"
      hint="Colour, badge and shortcut key of each status. The role drives check-in order and dimming."
      dirty={dirty}
      reset={reset}
      patch={draft}
      problems={() => unnamed('status', draft.statuses)}
    >
      <ListEditor<StatusDef>
        noun="status"
        items={draft.statuses}
        onChange={set}
        head={['', 'Name', 'Badge', 'Key', 'Role', 'Blocks', 'Done', '']}
        cols={`36px minmax(100px, 1fr) 52px 52px 112px 52px 44px ${ACTIONS}`}
        create={(name, items) => ({
          id: slugId(
            name,
            [...board.statuses, ...items].map((s) => s.id),
          ),
          name,
          color: NEUTRAL,
          badge: '●',
          key: KEY_CANDIDATES.find((k) => !items.some((s) => s.key === k)) ?? '?',
          role: 'open',
        })}
        lead={(s, patch) => <Swatch color={s.color} onChange={(color) => patch({ color })} />}
        fields={(s, patch) => (
          <>
            <input
              aria-label="Badge"
              className="sd-short"
              value={s.badge}
              onChange={(e) => patch({ badge: e.target.value })}
            />
            <input
              aria-label="Key"
              className="sd-short sd-key"
              value={s.key}
              onChange={(e) => patch({ key: e.target.value })}
            />
            <select
              aria-label="Role"
              className="sd-chip"
              data-role={s.role}
              value={s.role}
              onChange={(e) => patch({ role: e.target.value as StatusRole })}
            >
              {ROLES.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
            <span className="sd-done">
              <input
                type="checkbox"
                aria-label="Blocks"
                title="An open card in this status holds up its chain"
                checked={statusBlocks(s)}
                onChange={(e) => patch({ blocking: e.target.checked })}
              />
            </span>
          </>
        )}
        rowExtras={(s) => (
          <span className="sd-done">
            <input
              type="radio"
              name="done-status"
              aria-label="Done status"
              title="The Done status (⌥-click sets it)"
              checked={draft.doneStatusId === s.id}
              onChange={() =>
                setDraft((d) => ({
                  doneStatusId: s.id,
                  statuses: d.statuses.map((x) => (x.id === s.id ? { ...x, role: 'done' } : x)),
                }))
              }
            />
          </span>
        )}
      />
    </TabPanel>
  );
}

/** Code types the server loaded and this board does not use yet; adding one is part of the same Save as other edits. */
function CodeTypePicker({ draft, onAdd }: { draft: CardTypeDef[]; onAdd: (def: CardTypeDef) => void }) {
  const cardTypes = useCardTypes();
  const [pick, setPick] = useState('');
  const available = cardTypes.list.filter((t) => !draft.some((d) => d.codeType === t.manifest.id));
  if (available.length === 0 && cardTypes.unavailable.length === 0) return null;
  return (
    <div className="sd-code-types" data-testid="code-types">
      {available.length > 0 && (
        <div className="sd-add">
          <select aria-label="Code type" value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose a code type…</option>
            {available.map((t) => (
              <option key={t.manifest.id} value={t.manifest.id}>
                {t.manifest.icon} {t.manifest.name}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="cm-btn"
            disabled={!pick}
            onClick={() => {
              const m = cardTypes.get(pick)?.manifest;
              if (!m) return;
              onAdd({ id: m.id, name: m.name, icon: m.icon, codeType: m.id });
              setPick('');
            }}
          >
            Add code type
          </button>
        </div>
      )}
      {cardTypes.unavailable.map((u) => (
        <p key={u.id} className="sd-empty" role="note">
          Code type "{u.id}" could not be loaded: {u.reason}
        </p>
      ))}
    </div>
  );
}

function TypesTab(props: TabBody) {
  const { board } = props;
  const { draft, setDraft, dirty, reset } = useDraft(board.types);
  // A simple type with the same id (the built-in "risk") becomes the code type, so cards already using it keep working.
  const addCodeType = (def: CardTypeDef) =>
    setDraft((d) => (d.some((t) => t.id === def.id) ? d.map((t) => (t.id === def.id ? def : t)) : [...d, def]));
  return (
    <TabPanel
      {...props}
      label="Types"
      hint="The kinds of card, each with the icon shown on the card."
      dirty={dirty}
      reset={reset}
      patch={{ types: draft }}
      problems={() => unnamed('type', draft)}
    >
      <ListEditor<CardTypeDef>
        noun="type"
        items={draft}
        onChange={setDraft}
        head={['Icon', 'Name', '']}
        cols={`56px minmax(100px, 1fr) ${ACTIONS}`}
        create={(name, items) => ({
          id: slugId(
            name,
            [...board.types, ...items].map((t) => t.id),
          ),
          name,
          icon: '●',
        })}
        lead={(t, patch) =>
          t.codeType ? (
            <span className="sd-short" title={`Code type ${t.codeType}`} data-testid={`code-type-${t.id}`}>
              {t.icon}
            </span>
          ) : (
            <input
              aria-label="Icon"
              className="sd-short"
              value={t.icon}
              onChange={(e) => patch({ icon: e.target.value })}
            />
          )
        }
        nameLocked={(t) => t.codeType !== undefined}
        fields={() => null}
      />
      <CodeTypePicker draft={draft} onAdd={addCodeType} />
    </TabPanel>
  );
}

function FieldsTab(props: TabBody) {
  const { board } = props;
  const { draft, setDraft, dirty, reset } = useDraft(board.fields);
  return (
    <TabPanel
      {...props}
      label="Fields"
      hint="Extra fields on the back of every card."
      dirty={dirty}
      reset={reset}
      patch={{ fields: draft }}
      problems={() => unnamed('field', draft)}
    >
      <ListEditor<FieldDef>
        noun="field"
        items={draft}
        onChange={setDraft}
        head={['Name', 'Kind', '']}
        cols={`minmax(100px, 1fr) 140px ${ACTIONS}`}
        create={(name, items) => ({
          id: slugId(
            name,
            [...board.fields, ...items].map((f) => f.id),
          ),
          name,
          kind: 'text',
        })}
        fields={(f, patch) => (
          <select aria-label="Kind" value={f.kind} onChange={(e) => patch({ kind: e.target.value as FieldKind })}>
            {FIELD_KINDS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
        )}
      />
    </TabPanel>
  );
}

function RelationTypesTab(props: TabBody) {
  const { board } = props;
  const { draft, setDraft: setRaw, dirty, reset } = useDraft(board.relationTypes);
  // An emptied inverse input removes the key rather than storing a blank.
  const setDraft = (items: RelationTypeDef[]) =>
    setRaw(
      items.map(({ inverse, ...rest }) =>
        inverse === undefined || inverse.trim() === '' ? rest : { ...rest, inverse },
      ),
    );
  return (
    <TabPanel
      {...props}
      label="Relation types"
      hint="The typed lines drawn between cards, with their colour and line style."
      dirty={dirty}
      reset={reset}
      patch={{ relationTypes: draft }}
      problems={() => unnamed('relation type', draft)}
    >
      <ListEditor<RelationTypeDef>
        noun="relation type"
        items={draft}
        onChange={setDraft}
        head={['', 'Name', 'Inverse name', 'Line', 'Depends', 'Blocks', '']}
        cols={`36px minmax(100px, 1fr) minmax(100px, 1fr) 100px 140px 52px ${ACTIONS}`}
        create={(name, items) => ({
          id: slugId(
            name,
            [...board.relationTypes, ...items].map((t) => t.id),
          ),
          name,
          color: NEUTRAL,
          line: 'solid',
        })}
        lead={(t, patch) => <Swatch color={t.color} onChange={(color) => patch({ color })} />}
        fields={(t, patch) => (
          <>
            <input
              aria-label="Inverse name"
              placeholder={inverseNameOf(t)}
              value={t.inverse ?? ''}
              onChange={(e) => patch({ inverse: e.target.value })}
            />
            <select
              aria-label="Line"
              value={t.line}
              onChange={(e) => patch({ line: e.target.value as RelationTypeDef['line'] })}
            >
              {LINES.map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
            <select
              aria-label="Depends"
              title="Which end waits on the other"
              value={relationDependency(t)}
              onChange={(e) => {
                const dependency = e.target.value as RelationDependency;
                // Both flags are stored once a row changes; no direction never blocks.
                patch({ dependency, blocking: relationBlocks({ ...t, dependency }) });
              }}
            >
              {RELATION_DEPENDENCIES.map((d) => (
                <option key={d} value={d}>
                  {DEPENDENCY_LABELS[d]}
                </option>
              ))}
            </select>
            <span className="sd-done">
              <input
                type="checkbox"
                aria-label="Blocks"
                title="An open card at the other end holds the waiting end up"
                checked={relationBlocks(t)}
                disabled={relationDependency(t) === 'none'}
                onChange={(e) => patch({ dependency: relationDependency(t), blocking: e.target.checked })}
              />
            </span>
          </>
        )}
      />
    </TabPanel>
  );
}

function NumberInput({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <input
      aria-label={label}
      type="number"
      className="sd-number"
      value={Number.isFinite(value) ? value : ''}
      onChange={(e) => onChange(e.target.valueAsNumber)}
    />
  );
}

function ColumnsTab(props: TabBody) {
  const { board } = props;
  const { draft, setDraft, dirty, reset } = useDraft(board.zones);
  const problems = () => [
    ...unnamed('column', draft),
    ...(draft.some((z) => !Number.isFinite(z.x) || !Number.isFinite(z.width) || z.width <= 0)
      ? ['columns need a number for x and a width above 0']
      : []),
  ];
  return (
    <TabPanel
      {...props}
      label="Columns"
      hint="Columns across every lane, e.g. per team, domain or phase. Cards move along when a column moves. A logo is uploaded from the column's header on the board."
      dirty={dirty}
      reset={reset}
      patch={{ zones: draft }}
      problems={problems}
    >
      <ListEditor<ZoneDef>
        noun="column"
        items={draft}
        onChange={setDraft}
        head={['Name', 'Description', 'Icon', 'Colour', 'X', 'Width', '']}
        cols={`minmax(100px, 1fr) minmax(100px, 1fr) 120px 100px 80px 80px ${ACTIONS}`}
        create={(name, items) => ({
          id: slugId(
            name,
            [...board.zones, ...items].map((z) => z.id),
          ),
          name,
          x: items.reduce((end, z) => Math.max(end, z.x + z.width), 0),
          width: NEW_COLUMN_W,
        })}
        fields={(z, patch) => (
          <>
            <input
              aria-label="Description"
              value={z.description ?? ''}
              onChange={(e) => patch({ description: e.target.value || undefined })}
            />
            <select
              aria-label="Icon"
              value={z.image ? '(logo)' : (z.icon ?? '')}
              onChange={(e) => patch({ icon: e.target.value || undefined, image: undefined })}
            >
              <option value="">None</option>
              {z.image && (
                <option value="(logo)" disabled>
                  Logo
                </option>
              )}
              {z.icon && !COMMON_COLUMN_ICONS.includes(z.icon) && <option value={z.icon}>{z.icon}</option>}
              {COMMON_COLUMN_ICONS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <select
              aria-label="Colour"
              value={z.color ?? 'none'}
              onChange={(e) => patch({ color: e.target.value === 'none' ? undefined : (e.target.value as ColumnTint) })}
            >
              {COLUMN_TINTS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
            <NumberInput label="X" value={z.x} onChange={(x) => patch({ x })} />
            <NumberInput label="Width" value={z.width} onChange={(width) => patch({ width })} />
          </>
        )}
      />
    </TabPanel>
  );
}

function PeopleTab(props: TabBody) {
  const { board } = props;
  const { draft, setDraft, dirty, reset } = useDraft({ people: board.people, agents: board.agents });
  // A signed-in user's name comes from their account, and the server refuses any other.
  const fromLogin = (p: Person) => p.id.startsWith('u-');
  return (
    <TabPanel
      {...props}
      label="People & agents"
      hint="Who can own cards, and the agents that appear in the change log."
      dirty={dirty}
      reset={reset}
      patch={draft}
      problems={() => [
        ...unnamed('person', draft.people),
        ...unnamed('agent', draft.agents),
        ...(draft.people.some((p) => p.initials.trim() === '') ? ['every person needs initials'] : []),
      ]}
    >
      <h4 className="sd-subhead">People</h4>
      <ListEditor<Person>
        noun="person"
        items={draft.people}
        onChange={(people) => setDraft((d) => ({ ...d, people }))}
        head={['', 'Name', 'Initials', '']}
        cols={`36px minmax(100px, 1fr) 72px ${ACTIONS}`}
        create={(name, items) => ({
          id: slugId(
            name,
            [...board.people, ...items].map((p) => p.id),
            'p-',
          ),
          name,
          initials: initialsOf(name),
        })}
        lead={(p) => (
          <span className="sd-avatar" aria-hidden="true">
            {p.initials}
          </span>
        )}
        nameLocked={fromLogin}
        fields={(p, patch) => (
          <input
            aria-label="Initials"
            className="sd-short"
            readOnly={fromLogin(p)}
            value={p.initials}
            onChange={(e) => patch({ initials: e.target.value })}
          />
        )}
      />
      <h4 className="sd-subhead">Agents</h4>
      <ListEditor<AgentDef>
        noun="agent"
        items={draft.agents}
        onChange={(agents) => setDraft((d) => ({ ...d, agents }))}
        head={['', 'Name', '']}
        cols={`36px minmax(100px, 1fr) ${ACTIONS}`}
        create={(name, items) => ({
          id: slugId(
            name,
            [...board.agents, ...items].map((a) => a.id),
          ),
          name,
        })}
        lead={() => (
          <span className="sd-avatar sd-agent" aria-hidden="true">
            AI
          </span>
        )}
        fields={() => null}
      />
    </TabPanel>
  );
}

const INCOMING_OPTIONS: { value: IncomingLinks; label: string }[] = [
  { value: 'open', label: 'Open: links from other teams are active at once' },
  { value: 'editor', label: 'Anyone who may edit this board' },
  { value: 'admin', label: 'A board admin' },
];

function LinksTab(props: TabBody) {
  const { board } = props;
  const { draft, setDraft, dirty, reset } = useDraft({ incomingLinks: incomingLinksOf(board) });
  return (
    <TabPanel
      {...props}
      label="Links"
      hint="Who approves a link that someone who can't edit this board asks for from another board."
      dirty={dirty}
      reset={reset}
      patch={draft}
      problems={() => []}
    >
      <label className="sd-field">
        Links from other teams
        <select
          data-testid="settings-incoming-links"
          value={draft.incomingLinks}
          onChange={(e) => setDraft({ incomingLinks: e.target.value as IncomingLinks })}
        >
          {INCOMING_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
    </TabPanel>
  );
}

const SECTIONS = [
  { id: 'statuses', label: 'Statuses', Body: StatusesTab },
  { id: 'types', label: 'Types', Body: TypesTab },
  { id: 'fields', label: 'Fields', Body: FieldsTab },
  { id: 'relation-types', label: 'Relation types', Body: RelationTypesTab },
  { id: 'zones', label: 'Columns', Body: ColumnsTab },
  { id: 'people', label: 'People & agents', Body: PeopleTab },
  { id: 'links', label: 'Links', Body: LinksTab },
  { id: 'access', label: 'Access', Body: BoardAccessSection },
  { id: 'tracker', label: 'Tracker', Body: TrackerSection },
] as const;

/** "A", "A and B", "A, B and C". */
function listOf(names: string[]): string {
  return names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The board's vocabulary in a dialog (Settings, ⌘,): sections on the left, the active one on the right. All sections
 * stay mounted so an unsaved edit survives switching; each saves on its own. Esc, ✕ and the backdrop close it, but
 * with unsaved edits an inline bar asks first. Owns the keyboard (data-no-shortcuts), like the card modal.
 */
export function BoardSettings({ board, exec, onClose, returnFocus, initialSection = 'statuses' }: Props) {
  // A board type without columns (a brainstorm board) has no Columns section, and one that refuses tracker links (a
  // brainstorm board or a story map) no Tracker section: saving either would only be refused.
  const sections = SECTIONS.filter(
    (s) =>
      (s.id !== 'zones' || boardAllows(board, 'zone.update')) &&
      (s.id !== 'tracker' || boardAllows(board, 'card.setExternal')),
  );
  const [tab, setTab] = useState<SectionId>(
    sections.some((s) => s.id === initialSection) ? initialSection : 'statuses',
  );
  const [dirty, setDirty] = useState<Partial<Record<SectionId, boolean>>>({});
  const [confirming, setConfirming] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [savedAs, setSavedAs] = useState<string | null>(null);
  const orgAdmin = useContext(RolesContext)?.orgAdmin ?? false;
  const mayTemplate = orgAdmin && boardTypeOf(board) === 'main';
  const dialog = useRef<HTMLDivElement>(null);
  const keepEditing = useRef<HTMLButtonElement>(null);
  const onDirty = useCallback(
    (id: SectionId, d: boolean) => setDirty((prev) => (!!prev[id] === d ? prev : { ...prev, [id]: d })),
    [],
  );
  const unsaved = sections.filter((s) => dirty[s.id]);
  const asking = confirming && unsaved.length > 0;
  const requestClose = () => (unsaved.length ? setConfirming(true) : onClose());
  const focusTab = (id: SectionId) => dialog.current?.querySelector<HTMLElement>(`#settings-tab-${id}`)?.focus();

  useModal(dialog, {
    onEscape: () => {
      if (savingTemplate) return; // its own dialog takes Esc
      if (!asking) return requestClose();
      setConfirming(false);
      focusTab(tab); // the focused Keep editing button is about to go
    },
    onBackdrop: requestClose,
    initialFocus: () => dialog.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]'),
    returnFocus,
  });
  useEffect(() => {
    if (asking) keepEditing.current?.focus();
  }, [asking]);
  // Saved or reverted without the bar: forget the question, or the next edit would bring the bar back mid-typing.
  useEffect(() => {
    if (unsaved.length === 0) setConfirming(false);
  }, [unsaved.length]);

  const onTabKey = (e: KeyboardEvent) => {
    const i = sections.findIndex((s) => s.id === tab);
    const to =
      e.key === 'ArrowDown'
        ? (i + 1) % sections.length
        : e.key === 'ArrowUp'
          ? (i - 1 + sections.length) % sections.length
          : e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? sections.length - 1
              : -1;
    const next = SECTIONS[to];
    if (!next) return;
    e.preventDefault();
    setTab(next.id);
    focusTab(next.id);
  };

  return (
    <div className="modal-backdrop cm-backdrop" data-no-shortcuts="">
      <div
        id="board-settings"
        className="modal cm-modal sd-modal nowheel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        tabIndex={-1}
        ref={dialog}
        onKeyDown={(e) => {
          // Already open: keep ⌘, from opening the browser's own settings over the board.
          if ((e.metaKey || e.ctrlKey) && e.key === ',') e.preventDefault();
        }}
      >
        <header className="sd-head">
          <h2 id="settings-title">Board settings</h2>
          <button
            type="button"
            className="cm-icon-btn cm-close"
            aria-label="Close settings"
            title="Close (Esc)"
            onClick={requestClose}
          >
            <Cross />
          </button>
        </header>
        {(board.template || mayTemplate) && (
          <div className="sd-template">
            {board.template && (
              <span>{`Created from template "${board.template.name}" (v${board.template.version})`}</span>
            )}
            {mayTemplate && (
              <button type="button" className="cm-btn" onClick={() => setSavingTemplate(true)}>
                Save as template…
              </button>
            )}
            {savedAs && <span role="status">{`Saved as template "${savedAs}"`}</span>}
          </div>
        )}
        {savingTemplate && (
          <SaveAsTemplate
            boardId={board.id}
            onClose={() => setSavingTemplate(false)}
            onSaved={(t) => {
              setSavingTemplate(false);
              setSavedAs(t.name);
            }}
          />
        )}
        {asking && (
          <div className="sd-unsaved" role="alert">
            <span>Unsaved changes in {listOf(unsaved.map((s) => s.label))}</span>
            <button type="button" className="cm-btn cm-btn-quiet-danger" onClick={onClose}>
              Discard
            </button>
            <button
              type="button"
              className="cm-btn"
              ref={keepEditing}
              onClick={() => {
                setConfirming(false);
                focusTab(tab);
              }}
            >
              Keep editing
            </button>
          </div>
        )}
        <div className="sd-body">
          <nav className="sd-nav">
            <div role="tablist" aria-label="Settings sections" aria-orientation="vertical" onKeyDown={onTabKey}>
              {sections.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="tab"
                  id={`settings-tab-${s.id}`}
                  aria-controls={`settings-panel-${s.id}`}
                  aria-selected={tab === s.id}
                  aria-describedby={dirty[s.id] ? 'settings-unsaved-note' : undefined}
                  tabIndex={tab === s.id ? 0 : -1}
                  data-dirty={dirty[s.id] ? '' : undefined}
                  onClick={() => setTab(s.id)}
                >
                  {s.label}
                  {dirty[s.id] && <span className="sd-dot" aria-hidden="true" />}
                </button>
              ))}
            </div>
            <span id="settings-unsaved-note" hidden>
              Unsaved changes
            </span>
          </nav>
          <div className="sd-content">
            {sections.map(({ id, Body }) => (
              <Body key={id} id={id} board={board} exec={exec} active={tab === id} onDirty={onDirty} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
