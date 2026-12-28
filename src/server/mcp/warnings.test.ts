import { describe, expect, test } from 'vitest';
import type { LayoutProblem } from '../../shared/layout';
import type { Applied, BoardStore } from '../store';
import { notingWarnings, withWarnings } from './warnings';

const problem = (cardId: string): LayoutProblem => ({ kind: 'cutOff', cardId, laneId: 'l', message: `card ${cardId}` });

/** A store whose apply answers with the given warnings, one list per call. */
function stub(...answers: Partial<Applied>[]): BoardStore {
  const store = {
    calls: 0,
    async apply() {
      return { board: {}, change: {}, ...answers[this.calls++] } as Applied;
    },
    name: 'store',
  };
  return store as unknown as BoardStore;
}

describe('MCP write warnings (#47)', () => {
  test("a tool call's result carries every write's warnings", async () => {
    const store = notingWarnings(stub({ warnings: [problem('a')] }, {}, { warnings: [problem('b')] }));
    const out = await withWarnings(async () => {
      for (let i = 0; i < 3; i++)
        await store.apply('b1', { type: 'batch', commands: [] }, { kind: 'agent', agentId: 'x' } as never);
      return { card: { id: 'c' }, url: 'u' };
    });
    expect(out).toEqual({ card: { id: 'c' }, url: 'u', warnings: [problem('a'), problem('b')] });
  });

  test('no warnings leaves the result as it is; more than 20 lists 20 and the total', async () => {
    expect(await withWarnings(async () => ({ ok: true }))).toEqual({ ok: true });
    const many = Array.from({ length: 25 }, (_, i) => problem(`c${i}`));
    const store = notingWarnings(stub({ warnings: many.slice(0, 20), warnings_truncated: 25 }));
    const out = (await withWarnings(async () => {
      await store.apply('b1', { type: 'batch', commands: [] }, { kind: 'agent', agentId: 'x' } as never);
      return { done: true };
    })) as { warnings: LayoutProblem[]; warnings_truncated: number };
    expect(out.warnings).toHaveLength(20);
    expect(out.warnings_truncated).toBe(25);
  });

  test('other members of the store pass through unchanged', () => {
    const store = notingWarnings(stub()) as unknown as { name: string };
    expect(store.name).toBe('store');
  });
});
