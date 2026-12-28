// A roadmap shaped like the one of 2026-11-15 (#54), for tests: 7 waves (`##`), 32 bold themes, one table per theme with
// Ticket / Description / After / Status, 159 keyed rows and 42 "After" dependencies.

export const ROADMAP = { lanes: 7, themes: 32, cards: 159, relations: 42 } as const;

const STATUSES = ['Not started', 'In progress', 'Done', 'Blocked'];
/** Themes per wave: 5, 5, 5, 5, 4, 4, 4 = 32. */
const THEMES_PER_WAVE = [5, 5, 5, 5, 4, 4, 4];

/** The rows: ticket `T-n`, its wave and theme, and what it comes after. `drop` leaves a ticket out. */
export function roadmapMarkdown(opts: { status?: Record<string, string>; drop?: string[] } = {}): string {
  const out = [
    '# Roadmap',
    '',
    'Context that the import ignores, with a | pipe in it.',
    '',
    '```',
    '| Not | a table |',
    '|---|---|',
    '| in | code |',
    '```',
    '',
  ];
  let n = 0;
  let theme = 0;
  for (const [w, themes] of THEMES_PER_WAVE.entries()) {
    out.push(`## Wave ${w + 1}`, '', `Some notes about wave ${w + 1}.`, '');
    for (let t = 0; t < themes; t++) {
      theme++;
      // 159 = 31 themes of 5 and the last of 4.
      const size = theme === ROADMAP.themes ? 4 : 5;
      out.push(`**Theme ${theme}**`, '', '| Ticket | Description | After | Status |', '|---|---|---|:---:|');
      for (let i = 0; i < size; i++) {
        n++;
        const key = `T-${n}`;
        // Tickets 2 to 43 come after the one before: 42 dependencies.
        const after = n >= 2 && n <= 43 ? `T-${n - 1}` : '';
        const status = opts.status?.[key] ?? STATUSES[n % STATUSES.length]!;
        if (opts.drop?.includes(key)) continue;
        out.push(`| ${key} | Ticket ${n} \\| part ${theme} | ${after} | ${status} |`);
      }
      out.push('');
    }
  }
  return out.join('\n');
}
