import { Link } from 'lucide-react';
import { type MouseEvent, useContext, useEffect, useRef, useState } from 'react';
import type { Id } from '../../shared/types';
import { LinksContext } from './boardContexts';
import { CardJumpContext, type CardTarget } from './cardJump';
import { type ClonedOn, clonedOnText } from './clones';

/**
 * A linked clone's place of origin: the link icon in front of "<board> · <lane>". It sits inside the card face, on the
 * front (icon only when zoomed out) and on the back. The chip takes no click except its text, a button that jumps to
 * `target`, the owner's card; a click with a modifier goes on to the card, so meeting gestures still work.
 */
export function CloneLocationChip({
  cardId,
  location,
  title,
  target,
  side,
  detail,
}: {
  cardId: Id;
  location: string;
  title: string;
  target: CardTarget;
  side: 'front' | 'back';
  detail: 'icon' | 'full';
}) {
  const jump = useContext(CardJumpContext);
  return (
    <LinkChip
      testId={`clone-mark-${cardId}`}
      text={location}
      title={`${title} (${location})`}
      side={side}
      detail={detail}
      onActivate={() => jump(target)}
    />
  );
}

/** The source card's chip, in the clone's look: the first board that shows it as a clone ("Test", "Test +2"). */
export function ClonedOnChip({
  cardId,
  hosts,
  side,
  detail,
}: {
  cardId: Id;
  hosts: readonly ClonedOn[];
  side: 'front' | 'back';
  detail: 'icon' | 'full';
}) {
  const { boardTitleOf } = useContext(LinksContext);
  const jump = useContext(CardJumpContext);
  const [listed, setListed] = useState(false);
  const chipRef = useRef<HTMLSpanElement>(null);
  const titles = hosts.map((h) => boardTitleOf(h.boardId));
  const first = hosts[0];
  const goTo = (h: ClonedOn) => jump({ boardId: h.boardId, cardId: h.cloneId });
  return (
    <LinkChip
      chipRef={chipRef}
      testId={`also-on-${cardId}`}
      text={clonedOnText(titles)}
      title={`Also on ${titles.join(', ')}`}
      side={side}
      detail={detail}
      onActivate={first && (hosts.length === 1 ? () => goTo(first) : () => setListed((l) => !l))}
    >
      {listed && (
        <HostList
          testId={`also-on-list-${cardId}`}
          items={hosts.map((h, i) => ({ key: h.cloneId, label: titles[i] ?? '', go: () => goTo(h) }))}
          close={() => setListed(false)}
          trigger={chipRef.current?.querySelector<HTMLElement>('button.clone-chip-text') ?? null}
        />
      )}
    </LinkChip>
  );
}

/** The boards a card is also on, one button each: a small popover, closed by Esc, a click outside or a pick. */
function HostList({
  testId,
  items,
  close,
  trigger,
}: {
  testId: string;
  items: { key: string; label: string; go: () => void }[];
  close: () => void;
  /** The chip's own button: a pointerdown on it is its click's to handle, so the click toggles the list. */
  trigger: HTMLElement | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // `close` is a new function on every render of the chip; the listener and the first focus are set up once.
  const closeRef = useRef(close);
  closeRef.current = close;
  const triggerRef = useRef(trigger);
  triggerRef.current = trigger;
  useEffect(() => {
    ref.current?.querySelector('button')?.focus();
    const away = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return;
      if (ref.current?.contains(e.target) || triggerRef.current?.contains(e.target)) return;
      closeRef.current();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, []);
  return (
    <div
      ref={ref}
      className="clone-chip-list nodrag nopan"
      data-testid={testId}
      role="menu"
      style={{ pointerEvents: 'auto' }}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          close();
          trigger?.focus();
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          const buttons = [...(ref.current?.querySelectorAll('button') ?? [])];
          const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const step = e.key === 'ArrowDown' ? 1 : -1;
          buttons[(at + step + buttons.length) % buttons.length]?.focus();
        }
      }}
    >
      {items.map((i) => (
        <button
          key={i.key}
          type="button"
          role="menuitem"
          className="nodrag nopan"
          onClick={(e) => {
            e.stopPropagation();
            close();
            trigger?.focus();
            i.go();
          }}
        >
          {i.label}
        </button>
      ))}
    </div>
  );
}

/** A click that means a meeting gesture (⌥ Done, ⌃ status, ⌘/⇧ select) is not a jump: it goes on to the card. */
const isGesture = (e: MouseEvent) => e.altKey || e.ctrlKey || e.metaKey || e.shiftKey;

function LinkChip({
  testId,
  text,
  title,
  side,
  detail,
  onActivate,
  children,
  chipRef,
}: {
  chipRef?: React.Ref<HTMLSpanElement>;
  testId: string;
  text: string;
  title: string;
  side: 'front' | 'back';
  detail: 'icon' | 'full';
  /** What a plain click on the text does; without it (or at icon size) the chip is only a mark. */
  onActivate?: () => void;
  children?: React.ReactNode;
}) {
  return (
    <span
      ref={chipRef}
      className={`clone-chip ${side} ${detail}`}
      data-testid={`${testId}${side === 'back' ? '-back' : ''}`}
      title={title}
      style={{ pointerEvents: 'none' }}
    >
      <Link aria-hidden size={11} />
      {detail === 'full' &&
        (onActivate ? (
          <button
            type="button"
            className="clone-chip-text nodrag nopan"
            title={title}
            style={{ pointerEvents: 'auto' }}
            onClick={(e) => {
              if (isGesture(e)) return;
              e.stopPropagation();
              onActivate();
            }}
          >
            {text}
          </button>
        ) : (
          <span className="clone-chip-text">{text}</span>
        ))}
      {detail === 'full' && children}
    </span>
  );
}
