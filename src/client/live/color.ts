// Distinct on a light canvas, dark enough for white text on the name tag.
const PALETTE = [
  '#d33f49',
  '#e07a1f',
  '#a67c00',
  '#2f8f4e',
  '#0f8b8d',
  '#2b6cb0',
  '#5a4fcf',
  '#9b3fb5',
  '#c2347a',
  '#6b7280',
];

/** A stable colour for a person or agent key. */
export function pointerColor(key: string): string {
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return PALETTE[(h >>> 0) % PALETTE.length] ?? '#6b7280';
}
