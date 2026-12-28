import { useEffect, useRef } from 'react';
import { linkSentence } from '../../shared/links';
import type { Board, Id, RelationTypeDef } from '../../shared/types';
import { isEditable } from '../interaction/useShortcuts';

interface Props {
  board: Board;
  at: { x: number; y: number };
  /** The card the line was drawn from and the one it was dropped on: each option reads as a sentence about them. */
  fromTitle: string;
  toTitle: string;
  onPick: (typeId: Id) => void;
  onClose: () => void;
  /** The types to offer instead of the board's relation types (links between boards). */
  types?: readonly RelationTypeDef[];
  /** A line under the types, e.g. who a link will wait for. */
  outcome?: string | null;
}

/** One key per type: its first letter, or the first free digit when an earlier type already took that letter. */
export function pickerKeys(types: readonly RelationTypeDef[]): string[] {
  const used = new Set<string>();
  let digit = 1;
  return types.map((t) => {
    const letter = t.name[0]?.toLowerCase() ?? '';
    let key = letter;
    if (!letter || used.has(letter)) {
      while (used.has(String(digit))) digit++;
      key = String(digit);
    }
    used.add(key);
    return key;
  });
}

/** Inline list of relation types after a connection is drawn; the first letter of a name picks it. */
export function RelationPicker({
  board,
  at,
  fromTitle,
  toTitle,
  onPick,
  onClose,
  types = board.relationTypes,
  outcome,
}: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef({ types, onPick, onClose });
  latest.current = { types, onPick, onClose };
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditable(e.target)) return;
      const { types, onPick, onClose } = latest.current;
      if (e.key === 'Escape') {
        e.stopPropagation();
        return onClose();
      }
      if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
      const type = types[pickerKeys(types).indexOf(e.key.toLowerCase())];
      if (!type) return;
      e.preventDefault();
      e.stopPropagation();
      onPick(type.id);
    };
    const onPointerDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) latest.current.onClose();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);
  const keys = pickerKeys(types);
  return (
    <div ref={ref} className="status-popup" data-testid="relation-picker" style={{ left: at.x, top: at.y }}>
      {types.map((t, i) => {
        const sentence = linkSentence(t, fromTitle, toTitle);
        return (
          <button key={t.id} type="button" title={sentence} onClick={() => onPick(t.id)}>
            <kbd>{keys[i]?.toUpperCase()}</kbd>
            <span className="swatch" style={{ background: t.color }} />
            <span className="picker-sentence">{sentence}</span>
          </button>
        );
      })}
      {outcome && (
        <p className="relation-picker-outcome" data-testid="relation-picker-outcome">
          {outcome}
        </p>
      )}
    </div>
  );
}
