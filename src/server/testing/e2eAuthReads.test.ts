// Guard for ticket #42: Playwright loads every spec file before the `setup` project writes e2e/.auth, so a spec that
// reads a token or a saved session at module load fails in every fresh checkout. This scans the e2e sources for
// calls to the readers in e2e/auth.ts that are not deferred into a function.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const READERS = /\b(authHeaders|tokenFor|sessionCookieFor)\(/y;

/**
 * The 1-based lines of reader calls that run when the module loads: outside every function body, and not in an
 * arrow's expression body or a function's parameter list on the same line. Comments, strings and template literals
 * are skipped. A call in a `test.describe` callback counts as deferred (a known blind spot: keep reads in tests and hooks).
 */
function loadTimeReads(source: string): number[] {
  const found: number[] = [];
  const braces: boolean[] = []; // per open `{`: is it a function body?
  let line = 1;
  let lineStart = 0;
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === '\n') {
      line++;
      lineStart = i + 1;
      i++;
    } else if (c === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
    } else if (c === '/' && next === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? source.length : end + 2;
      for (let j = i; j < stop; j++) if (source[j] === '\n') line++;
      if (source.lastIndexOf('\n', stop - 1) >= i) lineStart = source.lastIndexOf('\n', stop - 1) + 1;
      i = stop;
    } else if (c === '"' || c === "'" || c === '`') {
      i++;
      while (i < source.length && source[i] !== c) {
        if (source[i] === '\\') i++;
        else if (source[i] === '\n') {
          line++;
          lineStart = i + 1;
        }
        i++;
      }
      i++;
    } else if (c === '{') {
      braces.push(/(=>|\)(\s*:\s*[^{};=()]+)?)\s*$/.test(source.slice(Math.max(0, i - 200), i)));
      i++;
    } else if (c === '}') {
      braces.pop();
      i++;
    } else {
      READERS.lastIndex = i;
      const m = READERS.exec(source);
      if (m && (i === 0 || !/[\w$.]/.test(source[i - 1] ?? ''))) {
        const before = source.slice(lineStart, i);
        if (!braces.some(Boolean) && !/=>|\bfunction\b/.test(before)) found.push(line);
        i += m[0].length;
      } else i++;
    }
  }
  return found;
}

describe('loadTimeReads', () => {
  it('finds a read at module level', () => {
    expect(loadTimeReads("import x from 'y';\nconst H = authHeaders('admin');\n")).toEqual([2]);
    expect(loadTimeReads('const T = { t: tokenFor() };')).toEqual([1]);
  });
  it('accepts reads deferred into a function', () => {
    const src = [
      "const headers = () => authHeaders('admin', 'types');",
      "export async function join(id: string, cookie = sessionCookieFor('admin')) {}",
      "test('x', async () => { await fetch(u, { headers: authHeaders('admin') }); });",
      'function f() {\n  if (a) {\n    tokenFor();\n  }\n}',
      'function g(): Probe {\n  return tokenFor();\n}',
      "// const H = authHeaders('admin');",
      "const s = 'authHeaders(';",
    ].join('\n');
    expect(loadTimeReads(src)).toEqual([]);
  });
});

describe('e2e sources', () => {
  it('read no token or saved session at module load', () => {
    const root = join(import.meta.dirname, '../../../e2e');
    const files = [
      ...readdirSync(root).map((f) => join(root, f)),
      ...readdirSync(join(root, 'demo')).map((f) => join(root, 'demo', f)),
    ].filter((f) => f.endsWith('.ts') && !f.endsWith('/auth.ts'));
    const offenders = files.flatMap((f) => loadTimeReads(readFileSync(f, 'utf8')).map((l) => `${f}:${l}`));
    expect(offenders).toEqual([]);
  });
});
