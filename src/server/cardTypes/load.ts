import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  CardTypeBehavior,
  CardTypeManifest,
  CardTypeRegistry,
  RegisteredCardType,
  TypeFieldKind,
} from '../../shared/cardTypes/api';
import type { Id } from '../../shared/types';

export type ModulePart = 'behavior' | 'face';

export interface LoadedTypes extends CardTypeRegistry {
  list(): { manifest: CardTypeManifest; hasFace: boolean }[];
  /** Folders that did not load, with why. They are also logged at startup. */
  unavailable: { id: string; reason: string }[];
  /** Compiled ES module source of a part, or undefined. */
  module(id: Id, part: ModulePart): string | undefined;
  /** A content hash of a compiled part, for caching in the browser. */
  etag(id: Id, part: ModulePart): string | undefined;
}

const TYPE_ID = /^[a-z][a-z0-9-]{0,62}$/;
const FIELD_KINDS: TypeFieldKind[] = ['integer', 'number', 'text', 'choice'];
/** The meeting keys (N new card, ⌘Z undo, F flip, Space walk), 0 (Fit board) and V (views) are not for types; modifiers are excluded by requiring a single key. */
const RESERVED_KEYS = new Set(['n', 'z', 'f', ' ', '0', 'v']);

const reasonOf = (e: unknown): string => {
  const errors = (e as { errors?: unknown[] }).errors;
  const first = Array.isArray(errors) && errors.length > 0 ? errors[0] : e;
  return (first instanceof Error ? first.message : String(first)).split('\n')[0]?.slice(0, 300) ?? 'unknown error';
};

function checkManifest(raw: unknown, folder: string): CardTypeManifest {
  if (typeof raw !== 'object' || raw === null) throw new Error('type.json must be an object');
  const m = raw as Record<string, unknown>;
  for (const key of ['id', 'name', 'icon', 'version'] as const) {
    if (typeof m[key] !== 'string' || (m[key] as string).trim() === '') throw new Error(`type.json needs a "${key}"`);
  }
  const id = m.id as string;
  if (!TYPE_ID.test(id)) throw new Error(`type id "${id}" must be lowercase letters, digits and dashes`);
  if (id !== folder) throw new Error(`folder name "${folder}" must equal the type id "${id}"`);
  if (!Array.isArray(m.fields)) throw new Error('type.json needs a "fields" array');
  const seen = new Set<string>();
  for (const f of m.fields as Record<string, unknown>[]) {
    if (typeof f?.id !== 'string' || typeof f.name !== 'string') throw new Error('every field needs an id and a name');
    if (seen.has(f.id)) throw new Error(`duplicate field "${f.id}"`);
    seen.add(f.id);
    if (!FIELD_KINDS.includes(f.kind as TypeFieldKind)) {
      throw new Error(`field "${f.id}" has an unknown kind (use ${FIELD_KINDS.join(', ')})`);
    }
    if (f.kind === 'choice' && !(Array.isArray(f.options) && f.options.every((o) => typeof o === 'string'))) {
      throw new Error(`choice field "${f.id}" needs string options`);
    }
    for (const bound of ['min', 'max'] as const) {
      if (f[bound] !== undefined && (typeof f[bound] !== 'number' || !Number.isFinite(f[bound]))) {
        throw new Error(`field "${f.id}": ${bound} must be a number`);
      }
    }
  }
  return m as unknown as CardTypeManifest;
}

function checkBehavior(behavior: unknown): CardTypeBehavior {
  if (typeof behavior !== 'object' || behavior === null) throw new Error('behavior.ts must export a default object');
  const b = behavior as CardTypeBehavior;
  for (const g of b.gestures ?? []) {
    if (typeof g?.key !== 'string' || [...g.key].length !== 1) {
      throw new Error(`gesture key "${g?.key}" must be a single key without modifiers`);
    }
    if (RESERVED_KEYS.has(g.key.toLowerCase())) throw new Error(`gesture key ${g.key} is reserved`);
    if (typeof g.apply !== 'function') throw new Error(`gesture "${g.key}" needs an apply function`);
  }
  return b;
}

async function compile(entry: string, browserOnly: boolean): Promise<string> {
  const result = await Bun.build({
    entrypoints: [entry],
    format: 'esm',
    target: 'browser',
    external: browserOnly ? ['react', 'react/jsx-runtime'] : [],
    jsx: { runtime: 'automatic', importSource: 'react', development: false },
    // Production JSX (jsx/jsxs from react/jsx-runtime), whatever mode the server runs in.
    define: { 'process.env.NODE_ENV': '"production"' },
    minify: false,
  });
  if (!result.success) throw new Error(result.logs.map((l) => l.message).join('; ') || 'build failed');
  const output = result.outputs[0];
  if (!output) throw new Error('build produced no output');
  return output.text();
}

/**
 * A face must share the app's one React (hooks break across copies), and the browser has no way to resolve bare
 * specifiers without an import map. So `import { a as b } from "react"` becomes a read from `globalThis.__SAB_REACT__`,
 * which the client fills in at startup (`src/client/cardTypes/shim.ts`).
 */
export function bindReact(source: string): string {
  return source.replace(
    /import\s*(?:(\w+)\s*,?\s*)?(?:\{([^}]*)\})?\s*from\s*["'](react|react\/jsx-runtime)["'];?/g,
    (_m, def: string | undefined, names: string | undefined, spec: string) => {
      const from = `globalThis.__SAB_REACT__[${JSON.stringify(spec)}]`;
      const parts: string[] = [];
      if (def) parts.push(`const ${def} = ${from}.default ?? ${from};`);
      if (names?.trim()) parts.push(`const { ${names.trim().replace(/\s+as\s+/g, ': ')} } = ${from};`);
      return parts.join(' ');
    },
  );
}

const exists = (path: string) => Bun.file(path).exists();

/**
 * Compiles every type folder in `dir` (`<id>/type.json`, `behavior.ts`, optional `face.tsx`). A folder that fails is
 * recorded in `unavailable` and skipped; the rest load. Trusted code: no sandbox.
 */
export async function loadCardTypes(dir: string): Promise<LoadedTypes> {
  const types = new Map<Id, RegisteredCardType & { hasFace: boolean }>();
  const modules = new Map<string, { source: string; etag: string }>();
  const unavailable: LoadedTypes['unavailable'] = [];

  let folders: string[];
  try {
    folders = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch (e) {
    unavailable.push({ id: dir, reason: `cannot read the card types directory: ${(e as Error).message}` });
    folders = [];
  }

  for (const folder of folders.sort()) {
    try {
      const manifest = checkManifest(JSON.parse(await readFile(join(dir, folder, 'type.json'), 'utf8')), folder);
      const behaviorSource = await compile(join(dir, folder, 'behavior.ts'), true);
      const imported = await import(`data:text/javascript;base64,${Buffer.from(behaviorSource).toString('base64')}`);
      const behavior = checkBehavior(imported.default);
      const hasFace = await exists(join(dir, folder, 'face.tsx'));
      const faceSource = hasFace ? bindReact(await compile(join(dir, folder, 'face.tsx'), true)) : undefined;
      types.set(manifest.id, { manifest, behavior, hasFace });
      for (const [part, source] of [
        ['behavior', behaviorSource],
        ['face', faceSource],
      ] as const) {
        if (source !== undefined) {
          modules.set(`${manifest.id}/${part}`, {
            source,
            etag: `"${createHash('sha1').update(source).digest('hex').slice(0, 16)}"`,
          });
        }
      }
    } catch (e) {
      unavailable.push({ id: folder, reason: reasonOf(e) });
    }
  }

  return {
    get: (id) => types.get(id),
    list: () => [...types.values()].map(({ manifest, hasFace }) => ({ manifest, hasFace })),
    unavailable,
    module: (id, part) => modules.get(`${id}/${part}`)?.source,
    etag: (id, part) => modules.get(`${id}/${part}`)?.etag,
  };
}
