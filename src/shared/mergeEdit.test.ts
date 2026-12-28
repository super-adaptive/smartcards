import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { applyTextChange, mergeOutsideEdit } from './mergeEdit';

describe('mergeOutsideEdit', () => {
  test('nothing of ours: theirs wins', () => expect(mergeOutsideEdit('abc', 'abc', 'abXc')).toBe('abXc'));
  test('nothing of theirs: ours stays', () => expect(mergeOutsideEdit('abc', 'abXc', 'abc')).toBe('abXc'));
  test('apart: both apply', () =>
    expect(mergeOutsideEdit('hello world', 'hello brave world', 'hello world!')).toBe('hello brave world!'));
  test('apart, ours after theirs: both apply', () =>
    expect(mergeOutsideEdit('hello world', 'hello world!', 'hello brave world')).toBe('hello brave world!'));
  test('overlapping: both survive whole, theirs then ours', () =>
    expect(mergeOutsideEdit('abcd', 'aXd', 'aYd')).toBe('aYd aXd'));
  test('partly overlapping: what either kept survives, theirs then ours', () =>
    expect(mergeOutsideEdit('abcdef', 'aXef', 'abYf')).toBe('abYf aXef'));
  test('same edit on both sides is not doubled', () => expect(mergeOutsideEdit('ab', 'abX', 'abX')).toBe('abX'));
  test('empty base', () => expect(mergeOutsideEdit('', 'mine', 'theirs')).toBe('theirs mine'));
  test('a surrogate pair is never split when two emoji differ in the low half only', () =>
    expect(mergeOutsideEdit('😀', '😁', '😂')).toBe('😂 😁'));

  test('edits at the ends and a comma in the middle all apply, with nothing doubled', () =>
    expect(mergeOutsideEdit('hello world', 'Xhello worldY', 'hello, world')).toBe('Xhello, worldY'));
  test('typing in one line and an agent changing two others keeps all three, once', () => {
    const base = 'line1\nline2\nline3\nline4';
    expect(mergeOutsideEdit(base, 'line1\nline2 typed\nline3\nline4', 'LINE1\nline2\nline3\nLINE4')).toBe(
      'LINE1\nline2 typed\nline3\nLINE4',
    );
  });
  test('one insertion extending the other by whole words is not doubled', () =>
    expect(mergeOutsideEdit('ab', 'ab X Y', 'ab X')).toBe('ab X Y'));
  test('a word and a longer word are two words: both are kept', () => {
    expect(mergeOutsideEdit('ab', 'abXY', 'abX')).toBe('abX abXY');
    expect(mergeOutsideEdit('ab c', 'ab XY c', 'ab X c')).toBe('ab X XY c');
  });
  test('a delete across a change brings text back rather than dropping the change', () =>
    expect(mergeOutsideEdit('one two three', 'one three', 'one TWO three')).toBe('one TWO three'));
  test('both deleting overlapping text: what either kept survives', () =>
    expect(mergeOutsideEdit('a b c d e', 'a d e', 'a b e')).toContain('b'));
  test('words are never cut apart to share letters', () => {
    expect(mergeOutsideEdit('on Friday', 'on Monday', 'on Tuesday')).toBe('on Tuesday Monday');
  });
  test('what two versions share is dropped on whole words', () => {
    expect(mergeOutsideEdit('see you', 'see me soon you', 'see them soon you')).toBe('see them me soon you');
  });
  test('an insertion of words that ends the other is kept once, the longer', () => {
    expect(mergeOutsideEdit('ab', 'X Y ab', 'Y ab')).toBe('X Y ab');
  });
  test('each side rewriting a sentence gives theirs, then ours, not word by word', () => {
    expect(mergeOutsideEdit('The quick brown fox.', 'A slow red cat.', 'One fast green hen.')).toBe(
      'One fast green hen A slow red cat.',
    );
  });
  test('rewrites apart from a word both kept stay on either side of it', () => {
    expect(mergeOutsideEdit('old one and old two', 'my one and my two', 'an one and an two')).toBe(
      'an my one and an my two',
    );
  });
  test('a sentence each rewrites beside one only one changed keeps the other sentence in place', () => {
    const base = 'First line here.\nSecond line here.';
    const ours = 'My first words.\nSecond line here.';
    const theirs = 'Their own text.\nSecond line edited.';
    expect(mergeOutsideEdit(base, ours, theirs)).toBe('Their own text My first words.\nSecond line edited.');
  });
  test('scattered edits past the word limit fall back to lines, so nothing doubles', () => {
    const lines = Array.from({ length: 3000 }, (_, l) => Array.from({ length: 10 }, (_, w) => `l${l}w${w}`).join(' '));
    const rewritten = lines.map((line, l) => (l % 5 === 0 ? line.replaceAll('w', 'REWRITTEN') : line));
    const base = lines.join('\n');
    const theirs = [...lines];
    theirs[3] = 'an agent wrote this line';
    const expected = [...rewritten];
    expected[3] = 'an agent wrote this line';
    expect(mergeOutsideEdit(base, rewritten.join('\n'), theirs.join('\n'))).toBe(expected.join('\n'));
  });
  test('repetitive words with scattered edits stay within a pinned time', () => {
    const words = Array.from({ length: 33_000 }, () => 'w');
    const ours = words.map((w, i) => (i % 7 === 0 ? `o${i}` : w));
    const theirs = words.map((w, i) => (i % 11 === 3 ? `t${i}` : w));
    const started = performance.now();
    const merged = mergeOutsideEdit(words.join(' '), ours.join(' '), theirs.join(' '));
    expect(performance.now() - started).toBeLessThan(1500);
    // Past the limits each side is kept whole, so theirs' last word and ours' first touch.
    const seen = new Set(merged.split(/\s+/).map((word) => word.replace(/^w(?=o)/, '')));
    for (const word of [...ours, ...theirs]) expect(seen.has(word)).toBe(true);
  });
  test('above the size limit the merge is linear, and keeps both', () => {
    const base = 'word '.repeat(90_000);
    const started = performance.now();
    expect(mergeOutsideEdit(base, `mine ${base}`, `${base}theirs`)).toBe(`mine ${base}theirs`);
    const merged = mergeOutsideEdit(
      base,
      `${base.slice(0, 1000)}MINE${base.slice(2000)}`,
      `${base.slice(0, 1500)}THEIRS${base.slice(2500)}`,
    );
    expect(performance.now() - started).toBeLessThan(200);
    expect(merged).toContain('MINE');
    expect(merged).toContain('THEIRS');
  });
  test('a large text with small edits at both ends merges quickly and exactly', () => {
    const base = Array.from({ length: 17_000 }, (_, i) => `w${i % 500}`).join(' ');
    const started = performance.now();
    expect(mergeOutsideEdit(base, `mine ${base}`, `${base} theirs`)).toBe(`mine ${base} theirs`);
    expect(performance.now() - started).toBeLessThan(500);
  });
  test('two full rewrites of a large text finish, and keep both', () => {
    const words = Array.from({ length: 17_000 }, (_, i) => `w${i}`);
    const started = performance.now();
    const merged = mergeOutsideEdit(
      words.join(' '),
      words.map((w) => `${w}o`).join(' '),
      words.map((w) => `T${w}`).join(' '),
    );
    expect(performance.now() - started).toBeLessThan(2000);
    expect(merged).toContain('w16999o');
    expect(merged).toContain('Tw16999');
  });
});

describe('mergeOutsideEdit, on random edits', () => {
  /** A small seeded generator (mulberry32), so a failure can be repeated. */
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const count = (lines: string[], line: string) => lines.filter((l) => l === line).length;

  test('every inserted token survives, and no base line is multiplied', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const r = random(seed);
      const pick = (n: number) => Math.floor(r() * n);
      const lineCount = 2 + pick(10);
      const base = Array.from({ length: lineCount }, (_, l) =>
        Array.from({ length: 1 + pick(6) }, (_, w) => `l${l}w${w}`).join(' '),
      ).join('\n');

      let serial = 0;
      const mutate = (open: string, close: string) => {
        const tokens: string[] = [];
        let words = base.split(/( |\n)/);
        for (let edit = pick(5); edit >= 0; edit--) {
          const at = pick(words.length + 1);
          const kind = pick(4);
          if (kind === 0 && words.length > 2) {
            words = [...words.slice(0, at), ...words.slice(at + 1 + pick(4))]; // a delete
          } else {
            const token = `${open}${++serial}${close}`;
            tokens.push(token);
            const glue = kind === 1 ? '\n' : ' ';
            words = [...words.slice(0, at), glue, token, glue, ...words.slice(at)];
          }
        }
        return { text: words.join(''), tokens };
      };
      const ours = mutate('O', 'o');
      const theirs = mutate('T', 't');
      const merged = mergeOutsideEdit(base, ours.text, theirs.text);

      for (const side of [ours, theirs]) {
        for (const token of side.tokens) {
          // A side may delete what it inserted earlier. A later delete may also glue a token to its neighbour.
          if (side.text.includes(token)) expect([seed, token, merged.includes(token)]).toEqual([seed, token, true]);
        }
      }
      const inputs = [base, ours.text, theirs.text].map((t) => t.split('\n'));
      const out = merged.split('\n');
      for (const line of base.split('\n')) {
        const most = Math.max(...inputs.map((lines) => count(lines, line)));
        expect([seed, line, count(out, line) <= most]).toEqual([seed, line, true]);
      }
    }
  });
});

describe('applyTextChange', () => {
  const docWith = (seed: string) => {
    const doc = new Y.Doc();
    const text = doc.getText('text');
    text.insert(0, seed);
    return { doc, text };
  };

  test('touches only the changed middle, so a concurrent insert elsewhere survives', () => {
    const { doc, text } = docWith('hello world');
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    other.getText('text').insert(0, '>> ');
    applyTextChange(text, 'hello brave world', 'me');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    expect(text.toString()).toBe('>> hello brave world');
  });

  test('carries the origin, in one transaction', () => {
    const { doc, text } = docWith('abcd');
    const origins: unknown[] = [];
    doc.on('update', (_u, origin) => origins.push(origin));
    applyTextChange(text, 'aXd', 'me');
    expect(text.toString()).toBe('aXd');
    expect(origins).toEqual(['me']);
  });

  test('no change makes no update', () => {
    const { doc, text } = docWith('same');
    let updates = 0;
    doc.on('update', () => updates++);
    applyTextChange(text, 'same', 'me');
    expect(updates).toBe(0);
  });

  test('an emoji replaced by another keeps valid text', () => {
    const { text } = docWith('😀');
    applyTextChange(text, '😁', 'me');
    expect(text.toString()).toBe('😁');
  });
});

describe('containment goes by whole words', () => {
  test('letters shared with a word do not make it the same word', () => {
    expect(mergeOutsideEdit('', 'the q', 't')).toBe('t the q');
    expect(mergeOutsideEdit('', 't', 'the q')).toBe('the q t');
    expect(mergeOutsideEdit('x', 'x car', 'x card')).toBe('x card car');
  });

  test('words in order inside the other still keep the longer', () => {
    expect(mergeOutsideEdit('x', 'x the quick fox', 'x quick')).toBe('x the quick fox');
  });

  test('much the same text keeps what it shares once; two rewrites stay whole', () => {
    expect(mergeOutsideEdit('seed', 'seed it card soon', 'seed card show soon')).toBe('seed it card show soon');
    expect(mergeOutsideEdit('x', 'x the dog ran off', 'x the cat sat down')).toBe('x the cat sat down dog ran off');
  });
});

describe('an insertion and a removal around repeated words', () => {
  test('does not slide into what the other side removed, bringing it back', () => {
    expect(mergeOutsideEdit('x y x', 'x y x x', 'x')).toBe('x x');
  });

  test('sliding is linear: a whole description of one repeated word takes no time', () => {
    const base = 'x '.repeat(50_000);
    const started = performance.now();
    const merged = mergeOutsideEdit(base, `${base}${'x '.repeat(50_000)}`, `${base}y`);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(merged.endsWith('y') || merged.includes('y')).toBe(true);
  });
});

describe('the same insertion on both sides', () => {
  test('is kept once, however the rest of each side made a diff place it', () => {
    const offered = 'S a1 a2 a3 b1 b4 b3 b2';
    expect(mergeOutsideEdit('S a1 b1 b2', `${offered} a4`, offered)).toBe(`${offered} a4`);
    expect(mergeOutsideEdit('S a1 b1 b2', offered, `${offered} a4`)).toBe(`${offered} a4`);
  });
});

describe('applyTextChange, part by part', () => {
  test('two changes apart are two edits: concurrent typing between them is kept once', () => {
    const doc = new Y.Doc();
    const text = doc.getText('t');
    text.insert(0, 'a middle z');
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    applyTextChange(text, 'a1 middle z2', null);
    other.getText('t').insert(5, 'X');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    expect(text.toString()).toBe('a1 midXdle z2');
    expect(other.getText('t').toString()).toBe('a1 midXdle z2');
  });

  test('a removed word goes with the space before it, so a word typed after it stays whole', () => {
    const doc = new Y.Doc();
    const text = doc.getText('t');
    text.insert(0, 'seed start soon');
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    applyTextChange(text, 'seed soon', null);
    other.getText('t').insert(10, ' there');
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(other));
    expect(text.toString()).toBe('seed there soon');
  });
});

describe('both kept where they would touch', () => {
  test('words of one version all in the other, in order, is that other being typed further', () => {
    expect(mergeOutsideEdit('S', 'S a2x b1x a3x a1x', 'S b1x a1x')).toBe('S a2x b1x a3x a1x');
    expect(mergeOutsideEdit('S', 'S b1x', 'S a b1x c')).toBe('S a b1x c');
  });

  test('one space goes between two characters that would otherwise touch', () => {
    expect(mergeOutsideEdit('old', 'old plus work', 'old mine')).toBe('old mine plus work');
    expect(mergeOutsideEdit('x', 'ours', 'theirs')).toBe('theirs ours');
  });

  test('no space where there already is whitespace, or where only the longer stays', () => {
    expect(mergeOutsideEdit('a b', 'a b ours ', 'a b theirs ')).toBe('a b theirs ours ');
    expect(mergeOutsideEdit('a', 'a one', 'a one two')).toBe('a one two');
    expect(mergeOutsideEdit('a\n', 'a\nours', 'a\ntheirs\n')).toBe('a\ntheirs\nours');
  });

  test('changes apart from each other get no space', () => {
    expect(mergeOutsideEdit('one two', 'oneX two', 'one twoY')).toBe('oneX twoY');
  });

  test('text too long to tokenize gets it as well', () => {
    const base = 'x'.repeat(500_000);
    expect(mergeOutsideEdit(base, `${base}ours`, `${base}theirs`).endsWith('theirs ours')).toBe(true);
  });
});
