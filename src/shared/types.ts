import type { BoardTypeId } from './boardTypes/api';
import type { BrainstormState, CardPos, Proposal } from './brainstorm';
import type { Clone, CloneInput } from './clones';
import type { ColumnTint } from './columns';
import type { CardRef, IncomingLinks } from './links';
import type { ColumnShift, ReleasedItem, SlotMove, StoryMap, UnreleasedItem } from './storyMap';
import type { TemplateRef } from './templates/model';
import type { CardExternal, SyncMark, SyncNote } from './trackers';
import type { Widget, WidgetKind, WidgetPatch } from './widgets';
export type Id = string;
export type StatusRole = 'open' | 'attention' | 'done' | 'dropped';
export interface StatusDef {
  id: Id;
  name: string;
  color: string;
  badge: string;
  key: string;
  role: StatusRole;
  /** An open card in this status holds up its chain on its own; absent means only the status id `blocked` does. */
  blocking?: boolean;
}
export interface CardTypeDef {
  id: Id;
  name: string;
  icon: string;
  /** Set when a code type (a folder loaded by the server, see `cardTypes/api.ts`) is enabled under this definition. */
  codeType?: Id;
}
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
/** What a code type stores on a card: its data, tagged with the type version that wrote it. */
export interface TypeData {
  v: string;
  data: Record<string, JsonValue>;
}
export type FieldKind = 'text' | 'longtext' | 'link' | 'date' | 'number' | 'person';
export interface FieldDef {
  id: Id;
  name: string;
  kind: FieldKind;
}
export interface RelationTypeDef {
  id: Id;
  name: string;
  color: string;
  line: 'solid' | 'dashed' | 'dotted';
  /** How the target card reads the relation ("Blocked by"); absent means the built-in inverse or the name itself. */
  inverse?: string;
  /** Which end depends on the other; absent means the built-in default (`blocks`: the target, `needs`: the source). */
  dependency?: RelationDependency;
  /** An open card the other end depends on holds that end up; absent means only `blocks` and `needs` do. */
  blocking?: boolean;
}
/** `from-depends`: the source waits on the target; `to-depends`: the target waits on the source; `none`: no direction. */
export type RelationDependency = 'from-depends' | 'to-depends' | 'none';
/** A column (stored as a zone): a vertical band across all lanes; cards keep their column in `Card.zoneId`. */
export interface ZoneDef {
  id: Id;
  name: string;
  /** Relative to the lane content area. */
  x: number;
  width: number;
  description?: string;
  /** A Lucide icon's component name (`isColumnIcon`); never together with `image`. */
  icon?: string;
  /** An inline png/jpeg/webp logo (`isColumnImage`); never together with `icon`. */
  image?: string;
  color?: ColumnTint;
}
type ZoneLook = Partial<Pick<ZoneDef, 'description' | 'icon' | 'image' | 'color'>>;
/**
 * Changes to one column: null clears description, icon, image or color; setting icon drops image and the other way
 * round; a new width moves the columns to the right (and their cards) along.
 */
export interface ZonePatch {
  name?: string;
  description?: string | null;
  icon?: string | null;
  image?: string | null;
  color?: ColumnTint | null;
  width?: number;
}
export interface Person {
  id: Id;
  name: string;
  initials: string;
}
export interface AgentDef {
  id: Id;
  name: string;
}
export type Actor =
  | { kind: 'person'; personId: Id }
  | { kind: 'agent'; agentId: Id; initiative: 'request'; onBehalfOf: Id }
  | { kind: 'agent'; agentId: Id; initiative: 'self' };
export type Stamp = { by: Actor; at: string }; // at = ISO timestamp
export interface OwnerRef {
  kind: 'person' | 'agent';
  id: Id;
}
export interface Note {
  id: Id;
  text: string;
  by: Actor;
  at: string;
}
export type Priority = 1 | 2 | 3 | 4 | null;
export interface Card {
  id: Id;
  laneId: Id;
  zoneId: Id | null;
  x: number;
  y: number; // x/y relative to the lane content area
  title: string;
  typeId: Id | null;
  statusId: Id;
  previousStatusId: Id | null;
  priority: Priority;
  owner: OwnerRef | null;
  description: string;
  fields: Record<Id, string | number | null>;
  /** Code type data, keyed by code type id; a type switch keeps the old type's data here, hidden. */
  typeData?: Record<Id, TypeData>;
  notes: Note[];
  link: string | null;
  /** Value cards of this card's lane it counts towards; missing on cards stored before links existed. */
  valueCardIds?: Id[];
  /** A free-text theme (#50), trimmed, 1–60 characters; cards of one group are placed together. Absent means none. */
  group?: string;
  /** A caller's stable name for the card (#52), unique on its board; `ext:<key>` names it in tool arguments. */
  key?: string;
  /** A brainstorm theme only: the stickies it replaced, whole (read it through `isTheme`). */
  gathered?: Card[];
  /** The tracker issue this card is linked to (see `trackers.ts`); set only by `card.setExternal`. */
  external?: CardExternal;
  /** Fields a two-way tracker sync flagged (a conflict, a value with no mapping), until someone opens the history. */
  syncMarks?: SyncMark[];
  createdBy: Stamp;
  updatedAt: string;
}
export interface ValueCard {
  id: Id;
  title: string;
  target: { current: number; target: number; unit: string } | null;
  achieved: Stamp | null;
  /** Set when the achieve came from the linked cards rather than by hand; only such an achieve is undone automatically. */
  auto?: boolean;
}
export interface Lane {
  id: Id;
  title: string;
  height: number;
  valueCards: ValueCard[];
} // order = index in Board.lanes
export interface Relation {
  id: Id;
  typeId: Id;
  from: Id;
  to: Id;
}
export type Baseline = { kind: 'lastCheckIn' } | { kind: 'window'; hours: number };
export interface CheckInSession {
  id: Id;
  startedAt: string;
  startedBy: Actor;
  baseline: Baseline;
}
export interface FilterState {
  hiddenStatusIds: Id[];
  hiddenTypeIds: Id[];
  priorities: Priority[] | null;
  ownerIds: Id[] | null;
  laneIds: Id[] | null;
  zoneIds: Id[] | null;
  provenance: ('person' | 'request' | 'self')[] | null;
  changedOnly: boolean;
  hiddenRelationTypeIds: Id[];
  mode: 'hide' | 'dim';
  /** Only the blocks and the cards they hold up ("Impacted by a block"); absent means off. */
  blockedOnly?: boolean;
  /** Only cards of these groups (#50; `""` is "no group"); absent or null means every group. */
  groups?: string[] | null;
}
export type ViewportPreset = 'far' | 'mid' | 'close' | 'fitBoard';
export interface SavedView {
  id: Id;
  name: string;
  filter: FilterState;
  viewport: ViewportPreset | null;
}
/** Lane geometry shared by every lane: the value column width and the lane content width (flow pixels). */
export interface BoardLayout {
  headerWidth: number;
  contentWidth: number;
}
export interface Board {
  id: Id;
  title: string;
  description: string;
  version: number; // version = seq of last applied change
  statuses: StatusDef[];
  doneStatusId: Id;
  types: CardTypeDef[];
  fields: FieldDef[];
  relationTypes: RelationTypeDef[];
  zones: ZoneDef[];
  people: Person[];
  agents: AgentDef[];
  lanes: Lane[];
  cards: Card[];
  relations: Relation[];
  views: SavedView[];
  activeCheckIn: CheckInSession | null;
  lastCheckIn: { id: Id; endedAt: string } | null;
  /** Missing on boards stored before lanes were resizable: read it through `boardLayout(board)`. */
  layout?: BoardLayout;
  /** The canvas this board is on, set at creation and never patched. Missing means the default canvas: read it through `canvasOf(board)`. */
  canvasId?: Id;
  /**
   * The group that owned this board before phase 3b, read from its stored owner; never `default`. Read by the group
   * migration alone (`src/server/legacyGroups.ts`) and dropped by its `board.retireLegacy`.
   */
  legacyClusterId?: Id;
  /** The board's type, set at creation and never patched. Missing means `main`: read it through `boardTypeOf(board)`. */
  type?: BoardTypeId;
  /** Who may link to this board without asking first. Missing means `editor`: read it through `incomingLinksOf(board)`. */
  incomingLinks?: IncomingLinks;
  /** Linked clones of cards on other boards of the canvas. Missing means none: read it through `clonesOf(board)`. */
  clones?: Clone[];
  /** Present exactly on `story-map` boards: which main board it feeds, what each column feeds, the slice line. */
  storyMap?: StoryMap;
  /** Present exactly on `brainstorm` boards: the pending proposals. */
  brainstorm?: BrainstormState;
  /** An archived board is hidden and read-only; missing means live: read it through `archivedOf(board)`. */
  archived?: Stamp;
  /**
   * A deleted board (`board.delete`) is in no list, not on the canvas and takes no write but its restore; missing means
   * live: read it through `deletedOf(board)`. Storage keeps it and its log, so `board.restore` brings it back.
   */
  deleted?: Stamp;
  /** Board admins, named editors and who may edit. Missing means no admins and everyone edits: read it through `boardAccessOf(board)`. */
  access?: { admins: Id[]; editors: Id[]; editing: 'everyone' | 'named' };
  /** Lane widgets, each naming its lane (see `widgets.ts`). Missing means none: read it through `widgetsOf(board)`. */
  widgets?: Widget[];
  /** The template this board was made from or last re-applied; set only by the server. */
  template?: TemplateRef;
}
export type CardInput = {
  id?: Id;
  laneId: Id;
  title: string;
  zoneId?: Id | null;
  typeId?: Id | null;
  statusId?: Id;
  priority?: Priority;
  owner?: OwnerRef | null;
  description?: string;
  fields?: Card['fields'];
  typeData?: Card['typeData'];
  link?: string | null;
  valueCardIds?: Id[];
  group?: string;
  key?: string;
  x?: number;
  y?: number;
  relatedTo?: Id[];
};
export type CardPatch = Partial<
  Pick<Card, 'title' | 'typeId' | 'priority' | 'owner' | 'description' | 'fields' | 'link' | 'valueCardIds'>
> & {
  /** A group to set (#50); `""` or null clears it. */
  group?: string | null;
  /** A key to set (#52); `""` or null clears it. */
  key?: string | null;
  /** Merged per code type id and per data key: a null value deletes that key, a null entry removes the type's data. */
  typeData?: Record<Id, TypeData | null>;
};

/** The type data a card holds for a code type, or null. */
export function typeDataOf(card: Card, codeType: Id): TypeData | null {
  return card.typeData?.[codeType] ?? null;
}
/** Where one moved card lands on the target board. */
export interface MovePlace {
  cardId: Id;
  laneId: Id;
  zoneId: Id | null;
  x: number;
  y: number;
}
/** At most this many cards go in one move. */
export const MAX_MOVE = 50;
/** What a move took from the source board, kept in its log entry so the way back can restore it. */
export interface MovedRecord {
  toSeq: number;
  cards: Card[];
  relations: Relation[];
  valueRefs: { cardId: Id; valueCardIds: Id[] }[];
  heights: { laneId: Id; height: number }[];
  /** A send (the source type's `leavesCloneOnMove`): the clones left where the cards were, each with its card's id. */
  leftClones?: Clone[];
}
export type Command =
  | { type: 'card.create'; card: CardInput }
  | { type: 'card.update'; cardId: Id; patch: CardPatch }
  | { type: 'card.setStatus'; cardId: Id; statusId: Id }
  | { type: 'card.toggleDone'; cardId: Id }
  | { type: 'card.move'; cardId: Id; laneId: Id; zoneId: Id | null; x: number; y: number }
  | { type: 'card.delete'; cardId: Id }
  /** Links a card to a tracker issue, or unlinks it with null (see `trackers.ts`). */
  | { type: 'card.setExternal'; cardId: Id; external: CardExternal | null }
  /** Sets a card's sync marks; with a note, a two-way run's record of a conflict or an unmapped value (runs only). */
  | { type: 'card.syncMarks'; cardId: Id; marks: SyncMark[] | null; note?: SyncNote }
  | { type: 'card.restore'; card: Card; relations: Relation[] }
  | { type: 'note.add'; cardId: Id; text: string; noteId?: Id }
  | { type: 'note.remove'; cardId: Id; noteId: Id }
  | { type: 'note.restore'; cardId: Id; note: Note; index: number }
  | { type: 'relation.add'; relation: { id?: Id; typeId: Id; from: Id; to: Id } }
  | { type: 'relation.remove'; relationId: Id }
  | { type: 'relation.reverse'; relationId: Id }
  | { type: 'relation.retype'; relationId: Id; typeId: Id }
  | { type: 'lane.create'; lane: { id?: Id; title: string; index?: number; height?: number } }
  | { type: 'lane.update'; laneId: Id; patch: { title?: string; height?: number } }
  /** Grow a lane upward: height += by and every card in it moves down by `by` (a layout shift, not a card change). */
  | { type: 'lane.growUp'; laneId: Id; by: number }
  | { type: 'lane.reorder'; laneIds: Id[] }
  | { type: 'lane.delete'; laneId: Id }
  | {
      type: 'valueCard.add';
      laneId: Id;
      valueCard: { id?: Id; title: string; target?: ValueCard['target']; achieved?: Stamp | null; auto?: boolean };
      index?: number;
    }
  | {
      type: 'valueCard.update';
      laneId: Id;
      valueCardId: Id;
      patch: { title?: string; target?: ValueCard['target'] };
    }
  | { type: 'valueCard.setAchieved'; laneId: Id; valueCardId: Id; achieved: boolean; auto?: boolean }
  | { type: 'valueCard.remove'; laneId: Id; valueCardId: Id }
  /**
   * Column (zone) edits applied to the board as the server has it, so edits made at the same time never overwrite
   * each other. A new column goes at the right; a board's first one spans the lanes and takes in every card.
   */
  | { type: 'zone.add'; zone: { id?: Id; name: string } & ZoneLook }
  | { type: 'zone.update'; zoneId: Id; patch: ZonePatch }
  | { type: 'zone.move'; zoneId: Id; step: -1 | 1 }
  | { type: 'zone.remove'; zoneId: Id }
  /** Lane widgets, one at a time (see `widgets.ts`); `index` is the place among the lane's widgets. */
  | {
      type: 'widget.add';
      widget: { id?: Id; laneId: Id; kind: WidgetKind; title?: string; valueCardId?: Id; weeks?: number };
      index?: number;
    }
  | { type: 'widget.update'; widgetId: Id; patch: WidgetPatch }
  | { type: 'widget.move'; widgetId: Id; laneId: Id; index: number }
  | { type: 'widget.remove'; widgetId: Id }
  | {
      type: 'config.update';
      patch: Partial<
        Pick<
          Board,
          | 'title'
          | 'description'
          | 'statuses'
          | 'doneStatusId'
          | 'types'
          | 'fields'
          | 'relationTypes'
          | 'zones'
          | 'people'
          | 'agents'
          | 'views'
          | 'layout'
          | 'incomingLinks'
        >
      >;
    }
  /** Linked clones (see `clones.ts`): a card of another board shown on this one. `clone.noted` is the server's only. */
  | { type: 'clone.add'; clone: CloneInput }
  | { type: 'clone.move'; cloneId: Id; laneId: Id; zoneId: Id | null; x: number; y: number }
  | { type: 'clone.remove'; cloneId: Id }
  | { type: 'clone.restore'; clone: Clone }
  | { type: 'clone.noted'; owner: { boardId: Id; seq: number; command: string }; cloneIds: Id[] }
  /** A brainstorm board's own commands (see `brainstorm.ts`; applied by its board type). */
  | {
      type: 'brainstorm.propose';
      title: string;
      description: string;
      cardIds: Id[];
      at?: { x: number; y: number };
      proposalId?: Id;
      homes?: Record<Id, { x: number; y: number }>;
      gathered?: Record<Id, { x: number; y: number }>;
      createdBy?: Stamp;
    }
  | { type: 'brainstorm.withdraw'; proposalId: Id; moves?: CardPos[] }
  | { type: 'brainstorm.reject'; proposalId: Id; moves?: CardPos[] }
  | { type: 'brainstorm.restoreProposal'; proposal: Proposal; moves: CardPos[] }
  | { type: 'brainstorm.prune'; proposalId: Id; cardIds: Id[]; withdraw?: boolean }
  | {
      type: 'brainstorm.accept';
      proposalId: Id;
      themeId?: Id;
      title?: string;
      description?: string;
      createdBy?: Stamp;
    }
  | { type: 'brainstorm.unaccept'; themeId: Id; proposal: Proposal }
  | { type: 'brainstorm.breakOpen'; themeId: Id; moves?: CardPos[] }
  | { type: 'brainstorm.regather'; theme: Card }
  /**
   * Closes the session (§9). Its resolved form carries the proposals it withdrew, the moves that sent their members
   * home and the stamp, so replay recomputes nothing; a new write works them out (whatever the sender put there).
   */
  | { type: 'brainstorm.archive'; withdrawn?: Proposal[]; moves?: CardPos[]; archived?: Stamp }
  /**
   * Brings an archived board back. Bare, it only lifts the archive (the canvas menu's restore); as the undo of an
   * archive it carries the withdrawn proposals and their moves, and must be that archive's logged inverse.
   */
  | { type: 'brainstorm.restore'; proposals?: Proposal[]; moves?: CardPos[] }
  /**
   * A story map's own commands (see `storyMap.ts`; applied by its board type). The `moves`, `height` and `x` of a
   * resolved form are logged so replay puts items exactly where the entry says; a client's are never trusted.
   */
  | {
      type: 'storyMap.add';
      card: Omit<CardInput, 'laneId' | 'x' | 'y' | 'zoneId' | 'relatedTo'>;
      zoneId: Id;
      slot: number;
      moves?: SlotMove[];
      height?: number | null;
    }
  | { type: 'storyMap.place'; itemId: Id; zoneId: Id; slot: number; moves?: SlotMove[]; height?: number | null }
  | { type: 'storyMap.setSlice'; slice: number }
  | {
      type: 'storyMap.addColumn';
      column: { id?: Id; name: string; width?: number; x?: number } & ZoneLook;
      laneId: Id;
      index?: number;
      moves?: ColumnShift[];
      /** The lanes' content width after the add: logged, so replay never recomputes it. A new write may ask for more. */
      contentWidth?: number;
    }
  | {
      type: 'storyMap.removeColumn';
      zoneId: Id;
      moves?: ColumnShift[];
      /** The width to restore: an undo of an add asks for the width from before it. */
      contentWidth?: number;
      /** The undo restores `contentWidth` only while the width is still this one (the width the add set). */
      ifWidth?: number;
    }
  /**
   * A client sends `release` with at most `cardIds` and `unrelease` with only `releaseSeq`; the store resolves them, and
   * only the resolved forms (the fields after those) are ever applied or logged (see `storyMapRelease.ts`).
   */
  | {
      type: 'storyMap.release';
      cardIds?: Id[];
      mainBoardId?: Id;
      mainSeq?: number;
      items?: ReleasedItem[];
      createdBy?: Stamp;
    }
  | {
      type: 'storyMap.unrelease';
      releaseSeq: number;
      mainBoardId?: Id;
      mainSeq?: number;
      items?: UnreleasedItem[];
    }
  /**
   * The main board's side of a release and of its undo: whole cards arrive, and leave again. The server's only: the store
   * writes them beside the story map's resolved release (`from`/`to` name that board and its seq), never a client.
   */
  | {
      type: 'card.arrive';
      from: { boardId: Id; seq: number };
      cards: Card[];
      heights: { laneId: Id; from: number; to: number }[];
      /** The story map's roster entries of the card authors this board's roster lacks; the arrival adds them. */
      people?: Person[];
      /** Likewise the agent authors, with the story map's names. */
      agents?: AgentDef[];
      /** A move's arrival: the relations that came with the cards (among them, or to cards already here). */
      relations?: Relation[];
      /** A move's arrival: clones of the moved cards already on this board, which go (the card itself is here now). */
      removeClones?: Clone[];
      /** A send onto a story map: the items its insert-and-push moves down, applied before the cards arrive. */
      moves?: SlotMove[];
    }
  | {
      type: 'card.depart';
      to: { boardId: Id; seq: number };
      cardIds: Id[];
      heights: { laneId: Id; height: number }[];
      /** The people the arrival added: each leaves again unless something else on the board still names them. */
      people?: Id[];
      agents?: Id[];
      /** The relations the arrival added: they leave with the cards. */
      relationIds?: Id[];
      /** The clones the arrival removed: they come back. */
      restoreClones?: Clone[];
      /** An undone send onto a story map: the arrival's pushes reversed, applied after the cards leave. */
      moves?: SlotMove[];
    }
  /**
   * Moving cards to another board of the canvas (see `cardMove.ts`). Sent to the source board with `to` and `places` (the
   * target coordinates); the server fills `moved` and logs it, a client-sent `moved` is refused by the store. The inverse
   * is `card.moveBack`, planned again by the server at undo time. Distinct from `card.move`, which places a card within
   * its own board.
   */
  | { type: 'card.moveToBoard'; to: Id; places: MovePlace[]; moved?: MovedRecord }
  | {
      type: 'card.moveBack';
      moveSeq: number;
      /** `to` is the board the cards are on now; with it the undo's own inverse is the move again (redo). */
      moved?: MovedRecord & { places: MovePlace[]; to?: Id };
    }
  /** A third board's clones of moved cards keep pointing at the card on its new owner. The server's only. */
  | {
      type: 'clone.repoint';
      from: { boardId: Id; seq: number };
      clones: { cloneId: Id; of: CardRef }[];
    }
  /** Applied in order, all or nothing; one change log entry and one undo step. No nesting, no check-in commands. */
  | { type: 'batch'; commands: Command[] }
  /** Board access, one change each (see `boardAccess.ts`). */
  | { type: 'board.addAdmin'; userId: Id }
  | { type: 'board.removeAdmin'; userId: Id }
  | { type: 'board.addEditor'; userId: Id }
  | { type: 'board.removeEditor'; userId: Id }
  | { type: 'board.setEditing'; editing: 'everyone' | 'named' }
  /** The group migration's last step on a board: its legacy owner goes. The server's only (`migrateGroups`); no undo. */
  | { type: 'board.retireLegacy' }
  /**
   * Deletes the board (a soft delete: see `boardLifecycle.ts`). Its resolved form carries the stamp, so replay recomputes
   * nothing; a new write stamps it itself and refuses one sent. Undone by `board.restore`.
   */
  | { type: 'board.delete'; deleted?: Stamp }
  /** Brings a deleted board back, placed on its canvas again (its old spot while free). Undone by `board.delete`. */
  | { type: 'board.restore' }
  | { type: 'checkIn.start'; baseline: Baseline; id?: Id }
  | { type: 'checkIn.end' };
export interface ChangeEntry {
  seq: number;
  at: string;
  actor: Actor;
  checkInId: Id | null;
  command: Command; // resolved: all generated ids and positions filled in, so re-applying is deterministic
  inverse: Command | null; // null for commands that cannot be undone (checkIn.*)
  cardIds: Id[]; // cards touched, for "changed since"
  principal?: Id; // the signed-in user whose login made this write; absent without login
  override?: Id; // the organisation admin whose emergency override allowed this write
  coEditors?: Actor[]; // shared text: anyone else who typed since the previous save
  via?: 'shared-text'; // the save of a shared-text session
}
