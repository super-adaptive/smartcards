import { useEffect, useState } from 'react';
import {
  COLUMN_TINTS,
  COMMON_COLUMN_ICONS,
  type ColumnTint,
  ICON_PACKS,
  type IconPack,
  type Look,
  type LookPatch,
  searchColumnIcons,
} from '../../shared/columns';
import { searchIconPacks } from '../api';
import { LookBadge } from './columnIcon';
import { downscaleImage, LOGO_ACCEPT } from './imageUpload';

const TINT_LABEL: Record<ColumnTint, string> = {
  none: 'No colour',
  slate: 'Slate',
  blue: 'Blue',
  teal: 'Teal',
  green: 'Green',
  amber: 'Amber',
  orange: 'Orange',
  rose: 'Rose',
  violet: 'Violet',
};

/**
 * The look of a column or an area in its editor: icon search and grid, logo upload and removal, and the tint swatches.
 * Each choice is one `onPatch`; a logo that cannot be used is said through `onError` (and the message cleared by the
 * next one that works).
 */
export function LookFields({
  look,
  onPatch,
  onError,
}: {
  look: Look;
  onPatch: (patch: LookPatch) => void;
  onError: (message: string | null) => void;
}) {
  const [query, setQuery] = useState('');
  const [pack, setPack] = useState<'all' | 'lucide' | IconPack>('all');
  const [found, setFound] = useState<{ ids: string[]; more: number }>({ ids: [], more: 0 });
  const q = query.trim();
  // The packs live on the server: ask after a pause in typing, and drop an answer a later question replaced.
  useEffect(() => {
    setFound({ ids: [], more: 0 });
    if (pack === 'lucide' || (pack === 'all' && !q)) return;
    const ask = new AbortController();
    const timer = setTimeout(() => {
      searchIconPacks(q, pack === 'all' ? undefined : pack, ask.signal)
        .then((r) => {
          if (!ask.signal.aborted) setFound(r);
        })
        .catch(() => {});
    }, 150);
    return () => {
      clearTimeout(timer);
      ask.abort();
    };
  }, [q, pack]);
  // Lucide: before a search the common icons, led by the chosen one when it isn't common; a search covers all of them.
  const lucide =
    pack !== 'all' && pack !== 'lucide'
      ? { names: [], more: 0 }
      : q
        ? searchColumnIcons(q)
        : {
            names:
              look.icon && !COMMON_COLUMN_ICONS.includes(look.icon)
                ? [look.icon, ...COMMON_COLUMN_ICONS]
                : COMMON_COLUMN_ICONS,
            more: 0,
          };
  const icons = [...lucide.names, ...found.ids];
  const more = lucide.more + found.more;
  const upload = async (file: File | undefined) => {
    if (!file) return;
    try {
      onPatch({ image: await downscaleImage(file) });
      onError(null);
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };
  return (
    <>
      <div className="column-editor-row">
        <span>Icon</span>
        <input
          type="search"
          placeholder="Search icons"
          aria-label="Search icons"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <select aria-label="Icon pack" value={pack} onChange={(e) => setPack(e.target.value as typeof pack)}>
          <option value="all">All packs</option>
          <option value="lucide">Lucide</option>
          {ICON_PACKS.map((p) => (
            <option key={p.prefix} value={p.prefix}>
              {p.name}
            </option>
          ))}
        </select>
      </div>
      <div className="column-icon-grid">
        <button
          type="button"
          className={!look.icon && !look.image ? 'selected' : ''}
          aria-label="No icon"
          aria-pressed={!look.icon && !look.image}
          onClick={() => onPatch({ icon: null, image: null })}
        >
          ∅
        </button>
        {icons.map((n) => (
          <button
            key={n}
            type="button"
            className={look.icon === n ? 'selected' : ''}
            aria-label={`Icon ${n}`}
            aria-pressed={look.icon === n}
            title={n}
            onClick={() => onPatch({ icon: n })}
          >
            <LookBadge look={{ icon: n }} size={18} />
          </button>
        ))}
        {more > 0 && <p className="column-icon-more">{more} more, narrow the search</p>}
      </div>
      <div className="column-editor-row">
        <span>Logo</span>
        <label className="column-upload">
          {look.image ? 'Replace logo…' : 'Upload logo…'}
          <input
            type="file"
            accept={LOGO_ACCEPT}
            aria-label="Upload logo"
            onChange={(e) => void upload(e.target.files?.[0])}
          />
        </label>
        {look.image && (
          <button type="button" onClick={() => onPatch({ image: null })}>
            Remove logo
          </button>
        )}
      </div>
      <div className="column-editor-row">
        <span>Colour</span>
        <div className="column-tints">
          {COLUMN_TINTS.map((t) => {
            const selected = (look.color ?? 'none') === t;
            return (
              <button
                key={t}
                type="button"
                className={`column-swatch tint-${t}${selected ? ' selected' : ''}`}
                aria-label={TINT_LABEL[t]}
                aria-pressed={selected}
                title={TINT_LABEL[t]}
                onClick={() => (t === 'none' ? onPatch({ color: null }) : onPatch({ color: t }))}
              />
            );
          })}
        </div>
      </div>
    </>
  );
}
