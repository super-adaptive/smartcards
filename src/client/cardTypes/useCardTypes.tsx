import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from 'react';
import type { CardTypeBehavior, CardTypeFace, CardTypeManifest } from '../../shared/cardTypes/api';
import { codeTypeOf } from '../../shared/cardTypes/runtime';
import type { Board, Card, Id, JsonValue } from '../../shared/types';
import './shim';

export interface LoadedClientType {
  manifest: CardTypeManifest;
  behavior: CardTypeBehavior;
  face?: CardTypeFace;
}

export interface CardTypes {
  get(codeType: Id): LoadedClientType | undefined;
  list: LoadedClientType[];
  /** Types the server could not load, for the settings screen. */
  unavailable: { id: string; reason: string }[];
  /** False until the first answer from the server; cards of a code type are not called unavailable before that. */
  ready: boolean;
}

export const NO_CARD_TYPES: CardTypes = { get: () => undefined, list: [], unavailable: [], ready: false };
export const CardTypesContext = createContext<CardTypes>(NO_CARD_TYPES);

/** The loaded types, from the nearest provider. */
export const useCardTypes = (): CardTypes => useContext(CardTypesContext);

interface Sources {
  fetchList: () => Promise<{
    types: { manifest: CardTypeManifest; hasFace: boolean }[];
    unavailable: { id: string; reason: string }[];
  }>;
  importModule: (url: string) => Promise<{ default?: unknown }>;
}

const base = (id: Id, part: string) => `/api/card-types/${encodeURIComponent(id)}/${part}.js`;

const browserSources: Sources = {
  fetchList: async () => {
    const res = await fetch('/api/card-types', { cache: 'no-store' });
    if (!res.ok) throw new Error(`card types: ${res.status}`);
    return res.json();
  },
  importModule: (url) => import(/* @vite-ignore */ url),
};

/** Loads the list once and every listed module once; a module that fails to import is reported as unavailable. */
export async function loadClientTypes(sources: Sources = browserSources): Promise<CardTypes> {
  const { types, unavailable } = await sources.fetchList();
  const loaded: LoadedClientType[] = [];
  const failed = [...unavailable];
  await Promise.all(
    types.map(async ({ manifest, hasFace }) => {
      try {
        const behavior = (await sources.importModule(base(manifest.id, 'behavior'))).default as CardTypeBehavior;
        const face = hasFace
          ? ((await sources.importModule(base(manifest.id, 'face'))).default as CardTypeFace)
          : undefined;
        loaded.push({ manifest, behavior, face });
      } catch (e) {
        failed.push({ id: manifest.id, reason: (e as Error).message });
      }
    }),
  );
  const byId = new Map(loaded.map((t) => [t.manifest.id, t]));
  return { get: (id) => byId.get(id), list: loaded, unavailable: failed, ready: true };
}

let shared: Promise<CardTypes> | null = null;

/** Loads the types once per page and provides them to the board. */
export function CardTypesProvider({ children, sources }: { children: ReactNode; sources?: Sources }) {
  const [types, setTypes] = useState<CardTypes>(NO_CARD_TYPES);
  useEffect(() => {
    let live = true;
    if (!sources && !shared) shared = loadClientTypes();
    const promise = sources ? loadClientTypes(sources) : (shared as Promise<CardTypes>);
    promise
      .then((t) => live && setTypes(t))
      .catch(() => {
        shared = null;
        // An old server without the route: no code types, and cards of one show as unavailable.
        if (live) setTypes({ ...NO_CARD_TYPES, ready: true });
      });
    return () => {
      live = false;
    };
  }, [sources]);
  return <CardTypesContext.Provider value={types}>{children}</CardTypesContext.Provider>;
}

/** The type data a card holds for its current code type (empty when none). */
export function dataOf(card: Card, codeType: Id): Record<string, JsonValue> {
  return card.typeData?.[codeType]?.data ?? {};
}

/** The code type a card uses and whether it can be used now. `unavailable` is only true once the server has answered. */
export function cardTypeState(types: CardTypes, board: Pick<Board, 'types'>, card: Pick<Card, 'typeId'>) {
  const codeType = codeTypeOf(board as Board, card);
  if (!codeType) return null;
  const type = types.get(codeType);
  return { codeType, type, unavailable: types.ready && !type };
}

/**
 * The Far colour of each card with a code type that supplies one, computed outside the frame loop. Recomputed when the
 * board or the loaded types change, never while drawing.
 */
export function useFarColors(board: Board, types: CardTypes): ReadonlyMap<Id, string> {
  return useMemo(() => {
    const colors = new Map<Id, string>();
    if (types.list.length === 0) return colors;
    for (const card of board.cards) {
      const codeType = codeTypeOf(board, card);
      const type = codeType ? types.get(codeType) : undefined;
      if (!codeType || !type?.behavior.farColor) continue;
      try {
        const color = type.behavior.farColor({ card, board, data: dataOf(card, codeType) });
        if (color) colors.set(card.id, color);
      } catch {
        // A type that throws just gets no marker.
      }
    }
    return colors;
  }, [board, types]);
}
