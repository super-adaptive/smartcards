/**
 * Writes THIRD_PARTY_LICENSES.md: the license of every package the app ships (its production dependencies and theirs),
 * with the license text the package carries. `--check` fails when the file is out of date instead of writing it.
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'THIRD_PARTY_LICENSES.md');

interface Manifest {
  name: string;
  version: string;
  license?: string;
  repository?: string | { url?: string };
  homepage?: string;
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

const read = (dir: string): Manifest => JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));

/** Where a package's import of `name` lands: the nearest node_modules above it, as Node resolves it. */
function find(name: string, from: string): string | null {
  for (let dir = from; ; dir = dirname(dir)) {
    const at = join(dir, 'node_modules', name);
    if (existsSync(join(at, 'package.json'))) return at;
    if (dir === ROOT || dir === dirname(dir)) return null;
  }
}

const packages = new Map<string, { dir: string; pkg: Manifest }>();
function visit(dir: string, pkg: Manifest): void {
  const optional = (name: string) => pkg.peerDependenciesMeta?.[name]?.optional === true;
  const peers = Object.keys(pkg.peerDependencies ?? {}).filter((name) => !optional(name));
  for (const name of [...Object.keys(pkg.dependencies ?? {}), ...peers]) {
    const at = find(name, dir);
    if (!at) throw new Error(`${name}, needed by ${pkg.name}, is not installed: run bun install`);
    const found = read(at);
    const key = `${found.name}@${found.version}`;
    if (packages.has(key)) continue;
    packages.set(key, { dir: at, pkg: found });
    visit(at, found);
  }
}
visit(ROOT, read(ROOT));

function section(key: string, dir: string, pkg: Manifest): string {
  const files = readdirSync(dir)
    .filter((f) => /^(licen[sc]e|notice|copying)([.-]|$)/i.test(f))
    .sort();
  const info = join(dir, 'info.json'); // Iconify's packages name the icon set's own license here
  const set = existsSync(info) ? JSON.parse(readFileSync(info, 'utf8')) : null;
  const repository = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url;
  const lines = [`## ${key}`, '', `License: ${set?.license?.spdx ?? pkg.license ?? 'see below'}`];
  if (set) lines.push(`Icons by ${set.author.name}: ${set.license.url}`);
  const home = repository ?? pkg.homepage;
  if (home) lines.push(`Source: ${home.replace(/^git\+/, '')}`);
  for (const f of files)
    lines.push('', '```text', readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n').trim(), '```');
  if (files.length === 0) lines.push('', 'The package carries no license file of its own.');
  return lines.join('\n');
}

const text = `${[
  '# Third-party licenses',
  'The packages Smartcards ships, each under its own license. Brand icons from Simple Icons remain trademarks of their owners.\nWritten by `bun run licenses`; do not edit by hand.',
  ...[...packages].sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, { dir, pkg }]) => section(key, dir, pkg)),
].join('\n\n')}\n`;

if (process.argv.includes('--check')) {
  if (!existsSync(OUT) || readFileSync(OUT, 'utf8') !== text) {
    console.error('THIRD_PARTY_LICENSES.md is out of date: run bun run licenses');
    process.exit(1);
  }
} else {
  writeFileSync(OUT, text);
  console.log(`${packages.size} packages written to THIRD_PARTY_LICENSES.md`);
}
