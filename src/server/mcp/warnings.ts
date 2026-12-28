// Layout warnings on MCP write results (#47): every board write a tool call makes notes what its `Applied` warned
// about, and the call's result carries them next to its item, with no work in the tools themselves.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { LayoutProblem } from '../../shared/layout';
import { type Applied, type BoardStore, MAX_WARNINGS } from '../store';
import type { Json } from './args';

type Noted = { warnings: LayoutProblem[]; total: number };
const scope = new AsyncLocalStorage<Noted>();

/** The store as the tools see it: the same store, whose `apply` notes its warnings for the tool call that made it. */
export function notingWarnings(store: BoardStore): BoardStore {
  return new Proxy(store, {
    get(target, key) {
      const value = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      if (key !== 'apply') return value.bind(target);
      return async (...args: Parameters<BoardStore['apply']>) => {
        const applied: Applied = await value.apply(target, args);
        const noted = scope.getStore();
        if (noted && applied.warnings) {
          noted.warnings.push(...applied.warnings);
          noted.total += applied.warnings_truncated ?? applied.warnings.length;
        }
        return applied;
      };
    },
  });
}

/** Runs one tool call; an object result gains `warnings` (and `warnings_truncated`) when its writes added any. */
export async function withWarnings(run: () => Promise<Json>): Promise<Json> {
  const noted: Noted = { warnings: [], total: 0 };
  const out = await scope.run(noted, run);
  if (noted.total === 0 || typeof out !== 'object' || out === null || Array.isArray(out)) return out;
  return {
    ...out,
    warnings: noted.warnings.slice(0, MAX_WARNINGS) as unknown as Json,
    ...(noted.total > MAX_WARNINGS && { warnings_truncated: noted.total }),
  };
}
