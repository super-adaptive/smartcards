// What a document import (#54) answers, shared by the server that plans it and the dialog that previews it.

import type { Id } from './types';

export const COLUMN_ROLES = ['key', 'title', 'description', 'status', 'link', 'after'] as const;
export type ColumnRole = (typeof COLUMN_ROLES)[number];
/** Which table header plays each role: a header name (any case), null for none, absent for the default. */
export type Columns = Partial<Record<ColumnRole, string | null>>;
/** What a sub-heading becomes: a goal (value card) of its lane, or a card group. */
export type Subheadings = 'goal' | 'group';

export interface PlanCard {
  key: string | null;
  title: string;
  lane: string;
  outcome: 'new' | 'updated' | 'unchanged';
  /** What an update changes: title, description, status, link, lane, goal, group, relations. */
  changes?: string[];
}

/** What the preview shows, and what an import answers (REST and MCP alike). */
export interface ImportPlan {
  /** The board imported into; null for a new board that a dry run did not make. */
  boardId: Id | null;
  /** Every table header found, in document order. */
  headers: string[];
  /** The header each role was read from (the first table's), or null. */
  columns: Record<ColumnRole, string | null>;
  subheadings: Subheadings;
  lanes: { title: string; new: boolean; cards: number }[];
  goals?: { lane: string; title: string; new: boolean; cards: number }[];
  groups?: { lane: string; title: string; cards: number }[];
  cards: { new: number; updated: number; unchanged: number; items: PlanCard[] };
  relations: { new: number; removed: number; unchanged: number };
  warnings: string[];
  /** Cards of the board whose key the document no longer has: they stay. */
  missing: { key: string; title: string; lane: string }[];
  /** Whether this answer wrote anything (never on a dry run, nor when nothing changed). */
  applied: boolean;
}
