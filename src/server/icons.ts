/**
 * The icon packs besides Lucide (`ICON_PACKS`): Iconify's JSON packages, read from disk the first time a pack is asked
 * for. The server is the one place that knows every pack name; the browser asks it to search and to draw.
 */
import { createRequire } from 'node:module';
import type { IconifyJSON } from '@iconify/types';
import { getIconData, iconToHTML, iconToSVG, replaceIDs } from '@iconify/utils';
import { ICON_PACKS, type IconPack, isColumnIcon, isPackIcon } from '../shared/columns';

const require = createRequire(import.meta.url);

interface Pack {
  json: IconifyJSON;
  /** Icon names (not aliases) A to Z, with their search keys (hyphens dropped). */
  names: { name: string; key: string }[];
}

const packs = new Map<IconPack, Pack>();

function packOf(prefix: IconPack): Pack {
  let pack = packs.get(prefix);
  if (!pack) {
    const json = require(`@iconify-json/${prefix}/icons.json`) as IconifyJSON;
    const names = Object.keys(json.icons)
      .sort()
      .map((name) => ({ name, key: name.replace(/-/g, '') }));
    pack = { json, names };
    packs.set(prefix, pack);
  }
  return pack;
}

function split(id: string): [IconPack, string] | undefined {
  if (!isPackIcon(id)) return undefined;
  const at = id.indexOf(':');
  return [id.slice(0, at) as IconPack, id.slice(at + 1)];
}

/** Whether a look's icon names a real icon: a Lucide name, or a pack icon its pack has (aliases included). */
export function iconExists(id: string): boolean {
  const parts = split(id);
  if (!parts) return isColumnIcon(id);
  return getIconData(packOf(parts[0]).json, parts[1]) !== null;
}

/** A pack icon as a standalone SVG document, or undefined when the pack hasn't got it. Lucide icons draw in the browser. */
export function iconSvg(id: string): string | undefined {
  const parts = split(id);
  if (!parts) return undefined;
  const data = getIconData(packOf(parts[0]).json, parts[1]);
  if (!data) return undefined;
  const { attributes, body } = iconToSVG(data, { height: 'auto' });
  return iconToHTML(replaceIDs(body), attributes);
}

/**
 * Pack icons whose name holds `query` (spaces and hyphens ignored): exact names first, then names that start with it,
 * then the rest, each A to Z by pack order and name. No `pack` searches all of them. An empty query lists `pack` A to
 * Z (nothing without a pack). At most `limit`; `more` counts the ones left out.
 */
export function searchPackIcons(
  query: string,
  { pack, limit = 120 }: { pack?: IconPack; limit?: number },
): { ids: string[]; more: number } {
  const q = query.toLowerCase().replace(/[\s-]+/g, '');
  if (!q && !pack) return { ids: [], more: 0 };
  const prefixes = pack ? [pack] : ICON_PACKS.map((p) => p.prefix);
  const hits: { id: string; rank: number; order: number }[] = [];
  let order = 0;
  for (const prefix of prefixes) {
    for (const { name, key } of packOf(prefix).names) {
      order++;
      if (q && !key.includes(q)) continue;
      hits.push({ id: `${prefix}:${name}`, rank: !q || key === q ? 0 : key.startsWith(q) ? 1 : 2, order });
    }
  }
  hits.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return { ids: hits.slice(0, limit).map((h) => h.id), more: Math.max(0, hits.length - limit) };
}
