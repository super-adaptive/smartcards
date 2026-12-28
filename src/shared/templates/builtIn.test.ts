import { describe, expect, test } from 'vitest';
import { BUILT_IN_TEMPLATES, builtInTemplate } from './builtIn';
import { templateErrors } from './model';

describe('built-in templates', () => {
  test.each(BUILT_IN_TEMPLATES.map((t) => [t.id, t] as const))('%s is valid', (_id, t) => {
    expect(
      templateErrors(
        t,
        BUILT_IN_TEMPLATES.filter((o) => o !== t),
      ),
    ).toEqual([]);
    expect(t.id.startsWith('builtin-')).toBe(true);
    expect(t.builtIn).toBe(true);
  });
  test('Act & Respond lanes', () => {
    expect(builtInTemplate('builtin-act-and-respond')?.setup.lanes.map((l) => l.title)).toEqual([
      'Inbox',
      'Actions',
      'Decisions',
      'Context',
      'Retro',
    ]);
    expect(builtInTemplate('nope')).toBeUndefined();
  });
});
