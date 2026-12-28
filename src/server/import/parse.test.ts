import { describe, expect, test } from 'vitest';
import { parseDocument, plainText, splitRow, urlOf } from './parse';
import { ROADMAP, roadmapMarkdown } from './roadmapFixture';

describe('crafted lines parse in linear time (#54 security review)', () => {
  test('long runs of spaces, # and markers stay fast', () => {
    const run = 200_000;
    const lines = [
      `## a${' '.repeat(run)}x`,
      `## ${'#'.repeat(run)}x`,
      `**${' '.repeat(run)}x`,
      `**a${'*'.repeat(run)}`,
      `x${' '.repeat(run)}:x`,
      `| ${'**a '.repeat(run / 4)} | ${'[a](x'.repeat(run / 5)} |`,
      `|---|---|`,
    ];
    const started = performance.now();
    parseDocument(lines.join('\n'));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  test('headings and bold lines read as before', () => {
    const doc = parseDocument('# Plan ##\n## Wave 1 ##\n**Search:**\n| Key | Title |\n|---|---|\n| K-1 | One |');
    expect(doc.title).toBe('Plan');
    expect(doc.tables[0]).toMatchObject({ lane: 'Wave 1', subheading: 'Search' });
  });
});

describe('parseDocument (#54)', () => {
  test('## is a lane, ### and a bold line are sub-headings, and each table sits under them', () => {
    const doc = parseDocument(
      [
        '# Plan',
        '## Now',
        '| Key | Title |',
        '| --- | --- |',
        '| A-1 | First |',
        '### Payments',
        '|Key|Title|',
        '|:-|-:|',
        '|A-2|Second|',
        '## Later ##',
        '**Search:**',
        '',
        '| Key | Title |',
        '|---|---|',
        '| A-3 | Third |',
      ].join('\n'),
    );
    expect(doc.title).toBe('Plan');
    expect(doc.tables.map((t) => [t.lane, t.subheading, t.rows.map((r) => r.cells[0])])).toEqual([
      ['Now', null, ['A-1']],
      ['Now', 'Payments', ['A-2']],
      ['Later', 'Search', ['A-3']],
    ]);
    expect(doc.tables[2]!.line).toBe(13);
    expect(doc.tables[2]!.rows[0]!.line).toBe(15);
  });

  test('a new ## clears the sub-heading; text, lists and fenced code are ignored', () => {
    const doc = parseDocument(
      [
        '## One',
        '### Theme',
        '## Two',
        'Some text | with a pipe',
        '- a list',
        '~~~',
        '| X | Y |',
        '|---|---|',
        '| 1 | 2 |',
        '~~~',
        '| X | Y |',
        '|---|---|',
        '| 1 | 2 |',
      ].join('\n'),
    );
    expect(doc.tables).toHaveLength(1);
    expect(doc.tables[0]!.lane).toBe('Two');
    expect(doc.tables[0]!.subheading).toBeNull();
  });

  test('escaped pipes stay in their cell, cells are trimmed, short rows are filled and long ones cut', () => {
    expect(splitRow('| a \\| b |  c  |')).toEqual(['a | b', 'c']);
    const doc = parseDocument('| A | B |\n|---|---|\n| only |\n| 1 | 2 | 3 |\n\n| 9 | 9 |');
    expect(doc.tables[0]!.rows.map((r) => r.cells)).toEqual([
      ['only', ''],
      ['1', '2'],
    ]);
    expect(doc.tables[0]!.lane).toBeNull();
  });

  test('a header without a matching delimiter row is not a table', () => {
    expect(parseDocument('| A | B |\n|---|\n| 1 | 2 |').tables).toEqual([]);
    expect(parseDocument('| A | B |\n| 1 | 2 |').tables).toEqual([]);
  });

  test('plain text drops inline marks and keeps link text; a link cell gives its URL', () => {
    expect(plainText('**Bold** and `code` and [text](https://x.test) and *em*')).toBe('Bold and code and text and em');
    expect(plainText('one<br>two')).toBe('one\ntwo');
    expect(urlOf('[#54](https://example.test/54)')).toBe('https://example.test/54');
    expect(urlOf('<https://example.test/a>')).toBe('https://example.test/a');
    expect(urlOf(' https://example.test/b ')).toBe('https://example.test/b');
    expect(urlOf('not a link')).toBeNull();
  });

  test('the roadmap reads as 32 tables in 7 lanes with 159 rows', () => {
    const doc = parseDocument(roadmapMarkdown());
    expect(doc.tables).toHaveLength(ROADMAP.themes);
    expect(new Set(doc.tables.map((t) => t.lane)).size).toBe(ROADMAP.lanes);
    expect(doc.tables.reduce((n, t) => n + t.rows.length, 0)).toBe(ROADMAP.cards);
    expect(doc.tables[0]!.rows[0]!.cells[1]).toBe('Ticket 1 | part 1');
  });
});
