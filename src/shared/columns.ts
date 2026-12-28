/** Board columns: the extras a zone carries besides its name and geometry (see the board columns design). */

import { dynamicIconImports } from 'lucide-react/dynamic';

export const COLUMN_TINTS = ['none', 'slate', 'blue', 'teal', 'green', 'amber', 'orange', 'rose', 'violet'] as const;
export type ColumnTint = (typeof COLUMN_TINTS)[number];

/**
 * The common icons: shown in the picker before a search and drawn without loading (see `columnIcon.tsx`). Any other
 * Lucide icon is accepted too (`isColumnIcon`).
 */
export const COMMON_COLUMN_ICONS: readonly string[] = [
  'Users',
  'User',
  'UsersRound',
  'Building',
  'Building2',
  'Briefcase',
  'Code',
  'Server',
  'Database',
  'Cloud',
  'Shield',
  'Lock',
  'Smartphone',
  'Monitor',
  'Globe',
  'Network',
  'Cpu',
  'Wrench',
  'Hammer',
  'Settings',
  'Rocket',
  'Flag',
  'Target',
  'Lightbulb',
  'FlaskConical',
  'Microscope',
  'BookOpen',
  'GraduationCap',
  'Megaphone',
  'MessageSquare',
  'Mail',
  'Phone',
  'Headphones',
  'ShoppingCart',
  'CreditCard',
  'Banknote',
  'ChartBar',
  'ChartLine',
  'ChartPie',
  'Truck',
  'Package',
  'Factory',
  'Leaf',
  'Heart',
  'Scale',
  'Gavel',
  'Palette',
  'PenTool',
  'Camera',
  'Calendar',
  'Clock',
  'Map',
  'Compass',
  'Layers',
  'Puzzle',
  'Star',
  'Zap',
  'Sparkles',
  'CircleCheck',
  'Hourglass',
];

/** Every Lucide icon: its component name (`Building2`, the stored name) to the file Lucide loads it from (`building-2`). */
const LUCIDE_FILES: ReadonlyMap<string, string> = new Map(
  Object.keys(dynamicIconImports).map((file) => [
    file
      .split('-')
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(''),
    file,
  ]),
);

/**
 * The icon packs besides Lucide, by their Iconify prefix. A look stores their icons as `<prefix>:<name>`; the server
 * holds their name lists (`src/server/icons.ts`).
 */
export const ICON_PACKS = [
  { prefix: 'tabler', name: 'Tabler' },
  { prefix: 'ph', name: 'Phosphor' },
  { prefix: 'mdi', name: 'Material Design' },
  { prefix: 'simple-icons', name: 'Brands' },
] as const;
export type IconPack = (typeof ICON_PACKS)[number]['prefix'];

const PACK_ICON = new RegExp(`^(${ICON_PACKS.map((p) => p.prefix).join('|')}):[a-z0-9]+(-[a-z0-9]+)*$`);

/** Whether `id` has the form of a pack icon (`tabler:building-store`). Whether the pack has it is the server's to say. */
export function isPackIcon(id: string): boolean {
  return PACK_ICON.test(id);
}

/** Whether a look may store `name`: a Lucide icon's component name, or a pack icon's id (`isPackIcon`). */
export function isColumnIcon(name: string): boolean {
  return LUCIDE_FILES.has(name) || isPackIcon(name);
}

/** The Lucide file name of an icon (`building-2` for `Building2`), or undefined for an unknown name. */
export function lucideFileName(name: string): string | undefined {
  return LUCIDE_FILES.get(name);
}

const squash = (s: string) => s.toLowerCase().replace(/[\s-]+/g, '');
const COMMON_RANK = new Map(COMMON_COLUMN_ICONS.map((n, i) => [n, i]));
const SEARCHABLE = [...LUCIDE_FILES].map(([name, file]) => ({ name, key: squash(file) }));

/**
 * The icons whose name holds `query` (spaces and hyphens ignored, so `chart bar` finds `ChartBar`): common icons first
 * in their own order, then an exact name, then names that start with it, then the rest A to Z. At most `limit`;
 * `more` counts the ones left out.
 */
export function searchColumnIcons(query: string, limit = 120): { names: string[]; more: number } {
  const q = squash(query);
  if (!q) return { names: [], more: 0 };
  const rank = (name: string, key: string) => (COMMON_RANK.has(name) ? 0 : key === q ? 1 : key.startsWith(q) ? 2 : 3);
  const hits = SEARCHABLE.filter((i) => i.key.includes(q)).sort(
    (a, b) =>
      rank(a.name, a.key) - rank(b.name, b.key) ||
      (COMMON_RANK.get(a.name) ?? 0) - (COMMON_RANK.get(b.name) ?? 0) ||
      a.name.localeCompare(b.name),
  );
  return { names: hits.slice(0, limit).map((i) => i.name), more: Math.max(0, hits.length - limit) };
}

/** Longest base64 data URL accepted for a column logo (the browser downscales to fit long before this). */
export const MAX_IMAGE_CHARS = 48 * 1024;
export const MIN_COLUMN_W = 160;
export const NEW_COLUMN_W = 400;

const IMAGE_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/;

/** A raster logo stored inline: png, jpeg or webp as base64, within the size limit. SVG is never accepted. */
export function isColumnImage(s: unknown): s is string {
  return typeof s === 'string' && s.length <= MAX_IMAGE_CHARS && IMAGE_URL.test(s);
}

interface Column {
  id: string;
  x: number;
  width: number;
}

export const rightEdge = (zones: readonly Column[]) => Math.max(0, ...zones.map((z) => z.x + z.width));

/**
 * A new column at the right of the existing ones, `NEW_COLUMN_W` wide. A board's first column spans `contentWidth`, so
 * every card already on the board falls inside it (and is adopted by it, see `config.update`).
 */
export function appendColumn<T extends Column>(
  zones: readonly T[],
  column: Omit<T, 'x' | 'width'>,
  contentWidth: number,
): T[] {
  const width = zones.length === 0 ? Math.max(NEW_COLUMN_W, contentWidth) : NEW_COLUMN_W;
  return [...zones, { ...column, x: rightEdge(zones), width } as T];
}

/** Ids for columns made in the browser or by MCP: short, and unlikely to meet another column's. */
export const newColumnId = () => `col-${crypto.randomUUID().slice(0, 8)}`;

/** Gives one column a new width; the columns to its right move along by the difference, so none overlap. */
export function resizeColumn<T extends Column>(zones: readonly T[], id: string, width: number): T[] {
  const target = zones.find((z) => z.id === id);
  if (!target) return [...zones];
  const dx = width - target.width;
  const edge = target.x + target.width;
  return zones.map((z) => (z.id === id ? { ...z, width } : z.x >= edge ? { ...z, x: z.x + dx } : z));
}

/** Swaps a column with its left (-1) or right (+1) neighbour in board order, packing the columns from the left. */
export function moveColumn<T extends Column>(zones: readonly T[], id: string, step: -1 | 1): T[] {
  const sorted = [...zones].sort((a, b) => a.x - b.x);
  const i = sorted.findIndex((z) => z.id === id);
  const j = i + step;
  if (i < 0 || j < 0 || j >= sorted.length) return [...zones];
  [sorted[i], sorted[j]] = [sorted[j] as T, sorted[i] as T];
  let x = Math.min(...zones.map((z) => z.x));
  return sorted.map((z) => {
    const placed = { ...z, x };
    x += z.width;
    return placed;
  });
}

/** The look an area or a column can carry: an icon or a logo (never both) and a tint. */
export interface Look {
  icon?: string;
  image?: string;
  color?: ColumnTint;
}

/** A change to a look: `null` removes a part. */
export interface LookPatch {
  icon?: string | null;
  image?: string | null;
  color?: ColumnTint | null;
}

/** The problems with a look, each starting with `label`. */
export function lookErrors(label: string, look: Look): string[] {
  const errors: string[] = [];
  if (look.icon !== undefined && (typeof look.icon !== 'string' || !isColumnIcon(look.icon)))
    errors.push(`${label}: unknown icon "${look.icon}"`);
  if (look.image !== undefined && !isColumnImage(look.image)) {
    errors.push(`${label}: image must be a png, jpeg or webp data URL of at most ${MAX_IMAGE_CHARS} characters`);
  }
  if (look.icon !== undefined && look.image !== undefined) errors.push(`${label}: has both an icon and an image`);
  if (look.color !== undefined && !(COLUMN_TINTS as readonly string[]).includes(look.color)) {
    errors.push(`${label}: unknown color "${look.color}"`);
  }
  return errors;
}
