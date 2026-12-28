// Reading a structured Markdown document for an import (#54): our own small reader, no dependency (design D1). It
// knows exactly the convention the import uses and ignores everything else: `##` headings (lanes), `###` headings and
// lines that are only bold (sub-headings), and GitHub pipe tables (cards). Fenced code is skipped whole.

/** One pipe table, with where it sits in the document. */
export interface DocTable {
  /** The text of the `##` heading above it; null before the first one. */
  lane: string | null;
  /** The sub-heading above it within its lane (`###` or a bold line); null when none. */
  subheading: string | null;
  headers: string[];
  rows: { cells: string[]; line: number }[];
  /** 1-based line of the header row. */
  line: number;
}

export interface ParsedDoc {
  /** The first `#` heading, if any: a new board's default title. */
  title: string | null;
  tables: DocTable[];
}

const FENCE = /^\s{0,3}(```|~~~)/;
const DELIMITER_CELL = /^:?-+:?$/;
/** A table cell is read up to this many characters: the inline regexes below then stay cheap on any input. */
export const MAX_CELL_LENGTH = 4000;

/** Up to three leading spaces off, as Markdown allows before a heading or a bold line. */
function unindent(line: string): string {
  let i = 0;
  while (i < 3 && line[i] === ' ') i++;
  return line.slice(i);
}

/**
 * An ATX heading (`## Title ##`), read with plain string scans: no regex with overlapping quantifiers runs on a line,
 * so a crafted line can't make the parse slow.
 */
function heading(line: string): { level: number; text: string } | null {
  const t = unindent(line);
  let level = 0;
  while (level < t.length && t[level] === '#') level++;
  if (level < 1 || level > 6) return null;
  const rest = t.slice(level);
  if (rest !== '' && rest[0] !== ' ' && rest[0] !== '\t') return null;
  let text = rest.trim();
  // A closing run of # goes when a space comes before it (or it is all there is).
  let end = text.length;
  while (end > 0 && text[end - 1] === '#') end--;
  if (end === 0) text = '';
  else if (end < text.length && (text[end - 1] === ' ' || text[end - 1] === '\t')) text = text.slice(0, end).trimEnd();
  return { level, text };
}

/** A line that is only bold text (`**Theme**`, `__Theme__`, a colon allowed after or inside), else null. */
function boldLine(line: string): string | null {
  let s = unindent(line).trim();
  if (s.endsWith(':')) s = s.slice(0, -1).trimEnd();
  for (const mark of ['**', '__']) {
    if (s.length > 4 && s.startsWith(mark) && s.endsWith(mark)) {
      const inner = s.slice(2, -2);
      if (inner.trim() !== '') return inner;
    }
  }
  return null;
}

/** Text with one trailing colon (and the spaces before it) dropped. */
const noColon = (s: string) => (s.endsWith(':') ? s.slice(0, -1).trimEnd() : s);

/** The cells of a table line: split on unescaped pipes, the outer pipes dropped, each trimmed; `\|` reads as `|`. */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (ch === '\\' && s[i + 1] === '|') {
      cell += '|';
      i++;
    } else if (ch === '|') {
      cells.push(cell.trim());
      cell = '';
    } else cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

const isDelimiter = (line: string) => {
  if (!line.includes('-')) return false;
  const cells = splitRow(line);
  return cells.length > 0 && cells.every((c) => DELIMITER_CELL.test(c));
};

/** Inline Markdown read as plain text: links keep their text, emphasis and code marks go, `<br>` is a line break. */
export function plainText(cell: string): string {
  return cell
    .slice(0, MAX_CELL_LENGTH)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(^|[^\w*])\*([^*\s][^*]*?)\*(?!\w)/g, '$1$2')
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .trim();
}

/** The URL a link cell holds: a Markdown link's target, an autolink, or a bare http(s) URL; null otherwise. */
export function urlOf(raw: string): string | null {
  const cell = raw.slice(0, MAX_CELL_LENGTH);
  const md = cell.match(/\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/);
  if (md) return md[1]!;
  const auto = cell.match(/<(https?:\/\/[^>\s]+)>/);
  if (auto) return auto[1]!;
  const bare = cell.trim().match(/^https?:\/\/\S+$/);
  return bare ? bare[0] : null;
}

/** Reads the document's headings, sub-headings and tables, in order. Never throws. */
export function parseDocument(markdown: string): ParsedDoc {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n');
  let title: string | null = null;
  let lane: string | null = null;
  let subheading: string | null = null;
  let fence: string | null = null;
  const tables: DocTable[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const f = line.match(FENCE);
    if (fence !== null) {
      if (f && f[1] === fence) fence = null;
      continue;
    }
    if (f) {
      fence = f[1]!;
      continue;
    }
    const h = heading(line);
    if (h) {
      const text = plainText(h.text);
      const level = h.level;
      if (level === 1) title ??= text || null;
      else if (level === 2) {
        lane = text;
        subheading = null;
      } else if (level === 3) subheading = text;
      continue;
    }
    const bold = line.includes('|') ? null : boldLine(line);
    if (bold !== null) {
      subheading = noColon(plainText(bold));
      continue;
    }
    // A table: a header row with pipes, then a delimiter row with as many cells.
    const next = lines[i + 1];
    if (line.includes('|') && next !== undefined && isDelimiter(next)) {
      const headers = splitRow(line).map(plainText);
      if (splitRow(next).length !== headers.length) continue;
      const table: DocTable = { lane, subheading, headers, rows: [], line: i + 1 };
      let j = i + 2;
      for (; j < lines.length; j++) {
        const row = lines[j]!;
        if (row.trim() === '' || !row.includes('|')) break;
        const cells = splitRow(row);
        // Short rows are filled with empty cells, long ones cut to the header (GitHub's reading).
        table.rows.push({
          cells: headers.map((_, k) => cells[k] ?? ''),
          line: j + 1,
        });
      }
      tables.push(table);
      i = j - 1;
    }
  }
  return { title, tables };
}
