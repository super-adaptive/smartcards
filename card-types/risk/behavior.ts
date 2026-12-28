import type { CardTypeBehavior } from '../../src/shared/cardTypes/api';

export type Band = 'Low' | 'Medium' | 'High';

/** Heat colours, chosen to stay apart from the status colours. The face uses CSS variables with these as fallback. */
export const BAND_COLORS: Record<Band, string> = { Low: '#5aa469', Medium: '#f2a33a', High: '#cf3a5a' };

/** Low 1–4, Medium 5–12, High 15–25 (13 and 14 cannot occur, so the bands meet). */
export function bandOf(score: number): Band {
  return score <= 4 ? 'Low' : score <= 12 ? 'Medium' : 'High';
}

const whole = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

function scoreOf(data: Readonly<Record<string, unknown>>): { score: number; band: Band } | null {
  const { likelihood, impact } = data;
  if (!whole(likelihood) || !whole(impact)) return null;
  const score = likelihood * impact;
  return { score, band: bandOf(score) };
}

const behavior: CardTypeBehavior = {
  derive: ({ data }) => scoreOf(data) ?? { score: null, band: null },
  farColor: ({ data }) => {
    const s = scoreOf(data);
    return s ? BAND_COLORS[s.band] : null;
  },
};

export default behavior;
