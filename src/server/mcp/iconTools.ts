// MCP search_icons: Lucide names first (searched like the picker does), then the packs' ids.

import { ICON_PACKS, searchColumnIcons } from '../../shared/columns';
import { searchPackIcons } from '../icons';
import { type Args, optNumber, optString, reqString, ToolError } from './args';

export function searchIcons(a: Args) {
  const query = reqString(a, 'query');
  const pack = optString(a, 'pack');
  const limit = optNumber(a, 'limit') ?? 40;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new ToolError('limit must be a whole number, 1 to 200');
  const other = ICON_PACKS.find((p) => p.prefix === pack);
  if (pack !== undefined && pack !== 'lucide' && !other) {
    throw new ToolError(`unknown pack "${pack}"; one of lucide, ${ICON_PACKS.map((p) => p.prefix).join(', ')}`);
  }
  const lucide = other ? { names: [], more: 0 } : searchColumnIcons(query, limit);
  const packs =
    pack === 'lucide'
      ? { ids: [], more: 0 }
      : searchPackIcons(query, { pack: other?.prefix, limit: limit - lucide.names.length });
  return { icons: [...lucide.names, ...packs.ids], more: lucide.more + packs.more };
}
