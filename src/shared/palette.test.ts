import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { PALETTE_VARIABLES } from './palette';

test('the renderer palette agrees with the CSS variables of styles.css (#56)', () => {
  const css = readFileSync(join(__dirname, '../client/styles.css'), 'utf8');
  const root = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')));
  for (const [name, value] of Object.entries(PALETTE_VARIABLES)) {
    const declared = root.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1]?.trim();
    expect(declared, name).toBe(value);
  }
});
