import { useCallback, useEffect, useRef, useState } from 'react';
import type { Id } from '../../shared/types';
import { type PersonalView, VIEW_ID, viewShapeErrors } from '../../shared/views';
import {
  ApiError,
  createMyView,
  deleteMyView,
  fetchMyViews,
  type MyViewInput,
  type MyViewPatch,
  patchMyView,
} from '../api';

/** Where views were kept before sign-in was always on: this browser, one list per canvas. Read once, then cleared. */
export const personalViewsKey = (canvasId: Id) => `sab.views.${canvasId}`;

/** The stored list; storage that throws, isn't JSON or isn't a list reads as none; malformed, foreign and repeated entries drop (the first of a repeated id stays). */
function readLocal(canvasId: Id): PersonalView[] {
  try {
    const raw = window.localStorage.getItem(personalViewsKey(canvasId));
    if (!raw) return [];
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return [];
    const seen = new Set<Id>();
    return list.filter((v): v is PersonalView => {
      const ok =
        typeof v === 'object' &&
        v !== null &&
        typeof v.id === 'string' &&
        VIEW_ID.test(v.id) &&
        !seen.has(v.id) &&
        typeof v.ownerId === 'string' &&
        v.canvasId === canvasId &&
        typeof v.updatedAt === 'string' &&
        viewShapeErrors(v).length === 0;
      if (ok) seen.add(v.id);
      return ok;
    });
  } catch {
    return [];
  }
}

/** What the old browser-only list had that the server's record needs: the view without the owner and time. */
const forServer = ({ name, target, filter, level }: PersonalView): MyViewInput => ({
  name,
  target,
  filter,
  ...(level ? { level } : {}),
});

const importing = new Map<Id, Promise<void>>();
/** Refusals about the asker rather than the view, kept like a network error or a 5xx. */
const NOT_THE_VIEW = new Set([401, 403]);

/**
 * Before sign-in was always on, personal views lived in this browser. Once, the first time a canvas loads, that list is
 * posted to the server and the key removed. One import runs per canvas at a time (StrictMode mounts twice). A view
 * the server refuses with a 4xx (the cap, a rejected shape) would be refused again, so it is dropped with one warning
 * naming it; a network error, a 5xx, a 401 or a 403 keeps it in the key for the next load.
 */
function importLocal(canvasId: Id): Promise<void> {
  let run = importing.get(canvasId);
  if (!run) {
    run = doImport(canvasId).finally(() => importing.delete(canvasId));
    importing.set(canvasId, run);
  }
  return run;
}

async function doImport(canvasId: Id): Promise<void> {
  const local = readLocal(canvasId);
  if (local.length === 0) {
    clearLocal(canvasId);
    return;
  }
  const left: PersonalView[] = [];
  const dropped: string[] = [];
  for (const view of local) {
    try {
      await createMyView(canvasId, forServer(view));
    } catch (e) {
      // A 401 or 403 is about who is asking (signed out, a viewer kind), not the view: a later load may take it.
      if (e instanceof ApiError && e.status >= 400 && e.status < 500 && !NOT_THE_VIEW.has(e.status))
        dropped.push(view.name);
      else left.push(view);
    }
  }
  if (dropped.length > 0)
    console.warn(`Personal views not imported (the server refused them): ${dropped.map((n) => `"${n}"`).join(', ')}`);
  try {
    if (left.length === 0) window.localStorage.removeItem(personalViewsKey(canvasId));
    else window.localStorage.setItem(personalViewsKey(canvasId), JSON.stringify(left));
  } catch {
    // storage that will not let go: the import repeats, as harmless as it can be
  }
}

function clearLocal(canvasId: Id): void {
  try {
    window.localStorage.removeItem(personalViewsKey(canvasId));
  } catch {
    // nothing to clear
  }
}

export interface PersonalViews {
  views: PersonalView[];
  /** False until the first read has answered (or failed): until then `views` is empty because nothing is known yet. */
  loaded: boolean;
  reload(): Promise<void>;
  create(view: MyViewInput): Promise<PersonalView>;
  patch(id: Id, patch: MyViewPatch): Promise<PersonalView>;
  remove(id: Id): Promise<void>;
}

/**
 * The person's own views on a canvas, through the my-views routes. Reads that fail read as none; writes that fail
 * reject.
 */
export function usePersonalViews(canvasId: Id): PersonalViews {
  const [views, setViews] = useState<PersonalView[]>([]);
  const [loaded, setLoaded] = useState(false);
  // A slow answer for an earlier canvas or login state must not overwrite the current one.
  const generation = useRef(0);

  const reload = useCallback(async () => {
    const mine = ++generation.current;
    let next: PersonalView[];
    try {
      next = await fetchMyViews(canvasId);
    } catch {
      next = [];
    }
    if (mine !== generation.current) return;
    setViews(next);
    setLoaded(true);
  }, [canvasId]);

  useEffect(() => {
    let current = true;
    importLocal(canvasId)
      .catch(() => {})
      .then(() => {
        if (current) void reload();
      });
    return () => {
      current = false;
    };
  }, [canvasId, reload]);

  const create = useCallback(
    async (view: MyViewInput) => {
      const made = await createMyView(canvasId, view);
      setViews((prev) => [...prev, made]);
      return made;
    },
    [canvasId],
  );

  const patch = useCallback(
    async (id: Id, change: MyViewPatch) => {
      const made = await patchMyView(canvasId, id, change);
      setViews((prev) => prev.map((v) => (v.id === id ? made : v)));
      return made;
    },
    [canvasId],
  );

  const remove = useCallback(
    async (id: Id) => {
      await deleteMyView(canvasId, id);
      setViews((prev) => prev.filter((v) => v.id !== id));
    },
    [canvasId],
  );

  return { views, loaded, reload, create, patch, remove };
}
