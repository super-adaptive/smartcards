import type { CardTypeFace, FaceProps } from '../../src/shared/cardTypes/api';
import { BAND_COLORS, type Band } from './behavior';

/** Class names live under .ct-risk so the face needs no app CSS. */
const STYLE = `
.ct-risk { display: flex; align-items: center; gap: 8px; border-left: 5px solid var(--heat); padding-left: 8px; line-height: 1; }
.ct-risk .ct-score { font-weight: 800; color: #1c2430; }
.ct-risk .ct-band { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.06em; padding: 2px 6px; border-radius: 3px; background: var(--heat); color: #1c2430; }
.ct-risk.ct-mid { position: absolute; right: 12px; bottom: 8px; border-left-width: 6px; }
.ct-risk.ct-mid .ct-score { font-size: 44px; }
.ct-risk.ct-mid .ct-band { display: none; }
.ct-risk.ct-close { margin: 2px 0; }
.ct-risk.ct-close .ct-score { font-size: 34px; }
.ct-risk.ct-back { border-left-width: 4px; margin: 4px 0; }
.ct-risk.ct-back .ct-score { font-size: 22px; }
.ct-risk.ct-unscored { --heat: #c5ccd6; }
.ct-risk.ct-unscored .ct-score { color: #6b7686; }
`;

const HEAT: Record<Band, string> = {
  Low: `var(--risk-low, ${BAND_COLORS.Low})`,
  Medium: `var(--risk-medium, ${BAND_COLORS.Medium})`,
  High: `var(--risk-high, ${BAND_COLORS.High})`,
};

function Score({ derived, className }: { derived: FaceProps['derived']; className: string }) {
  const score = derived.score;
  const band = derived.band as Band | null;
  const style = { '--heat': band ? HEAT[band] : undefined } as React.CSSProperties;
  return (
    <div
      className={`ct-risk ${className}${score === null ? ' ct-unscored' : ''}`}
      style={style}
      data-testid="risk-score"
      data-band={band ?? 'none'}
    >
      <style>{STYLE}</style>
      <span className="ct-score">{score ?? '–'}</span>
      {band && <span className="ct-band">{band}</span>}
    </div>
  );
}

const face: CardTypeFace = {
  Front: ({ derived, zoom }) => <Score derived={derived} className={zoom === 'mid' ? 'ct-mid' : 'ct-close'} />,
  Back: ({ derived }) => <Score derived={derived} className="ct-back" />,
};

export default face;
