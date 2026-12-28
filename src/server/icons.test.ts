import { describe, expect, test } from 'vitest';
import { iconExists, iconSvg, searchPackIcons } from './icons';

describe('pack icons', () => {
  test('an icon exists when its pack has it, aliases included; Lucide names are checked too', () => {
    expect(iconExists('tabler:building-store')).toBe(true);
    expect(iconExists('ph:storefront-bold')).toBe(true);
    expect(iconExists('mdi:store')).toBe(true);
    expect(iconExists('simple-icons:github')).toBe(true);
    expect(iconExists('tabler:no-such-icon-at-all')).toBe(false);
    expect(iconExists('Store')).toBe(true);
    expect(iconExists('NoSuchIcon')).toBe(false);
    expect(iconExists('fa:store')).toBe(false);
  });

  test('an icon is served as a standalone SVG that draws in currentColor', () => {
    const svg = iconSvg('tabler:building-store');
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg).toContain('currentColor');
    expect(svg).not.toMatch(/<script/i);
    expect(iconSvg('tabler:no-such-icon-at-all')).toBeUndefined();
    expect(iconSvg('Store')).toBeUndefined();
  });

  test('search ranks an exact name, then names starting with the query, then the rest', () => {
    const { ids } = searchPackIcons('store', { pack: 'mdi' });
    expect(ids[0]).toBe('mdi:store');
    const starts = ids.findIndex((id) => !id.startsWith('mdi:store'));
    expect(ids.slice(1, starts).every((id) => id.startsWith('mdi:store'))).toBe(true);
    expect(ids.slice(starts).every((id) => id.includes('store'))).toBe(true);
  });

  test('without a pack, search covers all four packs; spaces and hyphens are ignored', () => {
    const { ids } = searchPackIcons('building store', { limit: 1000 });
    expect(ids).toContain('tabler:building-store');
    expect(new Set(ids.map((id) => id.split(':')[0]))).toEqual(new Set(['tabler']));
    const brands = searchPackIcons('github', { limit: 1000 }).ids;
    expect(brands).toContain('simple-icons:github');
    expect(brands).toContain('mdi:github');
  });

  test('a limit keeps the first ones and counts the rest; an empty query lists a pack A to Z', () => {
    const all = searchPackIcons('arrow', { limit: 100_000 });
    const some = searchPackIcons('arrow', { limit: 50 });
    expect(some.ids).toEqual(all.ids.slice(0, 50));
    expect(some.more).toBe(all.ids.length - 50);
    const listed = searchPackIcons('', { pack: 'tabler', limit: 5 });
    expect(listed.ids).toEqual([...listed.ids].sort());
    expect(listed.ids).toHaveLength(5);
    expect(searchPackIcons('', {})).toEqual({ ids: [], more: 0 });
  });
});
