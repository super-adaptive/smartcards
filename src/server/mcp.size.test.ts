import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

const lines = (path: string) => readFileSync(path, 'utf8').trimEnd().split('\n').length;

test('mcp.ts stays at most 300 lines and each src/server/mcp/*.ts at most 400', () => {
  expect(lines(join(__dirname, 'mcp.ts'))).toBeLessThanOrEqual(300);
  const dir = join(__dirname, 'mcp');
  const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
  expect(files.length).toBeGreaterThan(0);
  const over = files.filter((f) => lines(join(dir, f)) > 400);
  expect(over).toEqual([]);
});
