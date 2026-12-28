/**
 * The API a card type author writes against. A type is a folder `<id>/` with `type.json` (a `CardTypeManifest`),
 * `behavior.ts` (default export: `CardTypeBehavior`) and optionally `face.tsx` (default export: `CardTypeFace`).
 * Import these as types only: `import type { CardTypeBehavior } from '../../src/shared/cardTypes/api'`.
 */
import type { ComponentType } from 'react';
import type { Board, Card, Id, JsonValue } from '../types';

export type TypeFieldKind = 'integer' | 'number' | 'text' | 'choice';

export interface TypeFieldDef {
  id: string;
  name: string;
  kind: TypeFieldKind;
  /** Inclusive bounds for `integer` and `number`. */
  min?: number;
  max?: number;
  /** The allowed values of a `choice`. */
  options?: string[];
}

/** The contents of `type.json`. */
export interface CardTypeManifest {
  id: Id;
  name: string;
  icon: string;
  /** Written with the data (`TypeData.v`) so a type can cope with older shapes. */
  version: string;
  fields: TypeFieldDef[];
}

/** A change a type reacts to. `from` and `to` are status, lane or zone (column) ids. */
export interface TypeEvent {
  kind: 'status' | 'lane' | 'zone';
  from: Id | null;
  to: Id | null;
}

/** What a reaction may change, on its own card only. `data` is merged into the type data. */
export interface ReactionPatch {
  data?: Record<string, JsonValue>;
  statusId?: Id;
  fields?: Card['fields'];
}

export type ReactionResult = undefined | { patch: ReactionPatch } | { refuse: string };

/** Read-only view handed to a type: its card, its data and the whole board. */
export interface TypeContext {
  card: Readonly<Card>;
  data: Readonly<Record<string, JsonValue>>;
  board: Readonly<Board>;
}

export interface TypeGesture {
  /** A single key, never `n`, `f`, `z`, Space or `0` (Fit board), and never with a modifier. */
  key: string;
  label: string;
  /** Returns the new type data (merged into the card's) for the hovered card. */
  apply(ctx: TypeContext): Record<string, JsonValue>;
}

export interface CardTypeBehavior {
  /** Extra checks on top of the built-in ones from `type.json`; returns messages, empty when fine. */
  validate?(ctx: TypeContext): string[];
  /** Values computed from the card, shown by the face. Pure. */
  derive?(ctx: TypeContext): Record<string, string | number | null>;
  /** Called after status, lane and column changes of a card of this type. Not on undo or replay. */
  react?(event: TypeEvent, ctx: TypeContext): ReactionResult;
  /** The one colour the card gets at Far zoom (a `#rrggbb` string), or null. Never runs in the frame loop. */
  farColor?(ctx: TypeContext): string | null;
  gestures?: TypeGesture[];
}

export interface FaceProps {
  card: Card;
  data: Record<string, JsonValue>;
  derived: Record<string, string | number | null>;
  board: Board;
  zoom: 'mid' | 'close';
}

export interface CardTypeFace {
  Front?: ComponentType<FaceProps>;
  Back?: ComponentType<FaceProps>;
}

export interface RegisteredCardType {
  manifest: CardTypeManifest;
  behavior: CardTypeBehavior;
}

/** What `applyCommand` consults for new writes. Absent on replay, undo and in the browser. */
export interface CardTypeRegistry {
  get(codeType: Id): RegisteredCardType | undefined;
}
