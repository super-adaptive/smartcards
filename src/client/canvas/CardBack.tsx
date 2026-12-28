import { type ReactNode, useLayoutEffect, useRef } from 'react';
import { authorLabel } from '../../shared/authors';
import { relationReading } from '../../shared/links';
import { externalName } from '../../shared/trackers';
import type { Board, Card, FieldDef } from '../../shared/types';
import { TypeFace } from '../cardTypes/TypeFace';
import { cardTypeState, dataOf, useCardTypes } from '../cardTypes/useCardTypes';
import { provenanceText } from './CardEditor';
import { formatStamp } from './formatStamp';

/** The scale (never above 1) that makes content of the given size fit inside the box. */
export function fitScale(content: { width: number; height: number }, box: { width: number; height: number }): number {
  if (content.width <= 0 || content.height <= 0 || box.width <= 0 || box.height <= 0) return 1;
  return Math.min(1, box.width / content.width, box.height / content.height);
}

function fieldText(board: Board, field: FieldDef, raw: string | number | null | undefined): string {
  if (raw == null || raw === '') return '';
  if (field.kind === 'person') return board.people.find((p) => p.id === raw)?.name ?? String(raw);
  return String(raw);
}

/**
 * The back of a card: everything the card knows, as plain text, scaled down until it fits the card.
 * Never scrolls and holds no controls (the editor lives in the card modal). The content is laid out at the
 * box width, measured, then re-laid out at box width / scale so the shrunk text still fills the box.
 */
export function CardBack({ card, board, marks }: { card: Card; board: Board; marks?: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const fit = useRef<() => void>(() => {});
  fit.current = () => {
    const outer = box.current;
    const el = inner.current;
    if (!outer || !el) return;
    const size = { width: outer.clientWidth, height: outer.clientHeight };
    el.style.transform = 'none';
    el.style.width = `${size.width}px`;
    const scale = fitScale({ width: el.scrollWidth, height: el.scrollHeight }, size);
    el.style.width = `${size.width / scale}px`;
    el.style.transform = scale < 1 ? `scale(${scale})` : 'none';
  };
  // After every render (the card or board changed) and whenever the box is resized.
  useLayoutEffect(() => fit.current());
  useLayoutEffect(() => {
    if (!box.current || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fit.current());
    observer.observe(box.current);
    return () => observer.disconnect();
  }, []);

  const type = board.types.find((t) => t.id === card.typeId);
  const codeState = cardTypeState(useCardTypes(), board, card);
  const owner = card.owner
    ? card.owner.kind === 'person'
      ? board.people.find((p) => p.id === card.owner?.id)?.name
      : board.agents.find((a) => a.id === card.owner?.id)?.name
    : undefined;
  const meta = [type && `${type.icon} ${type.name}`, card.priority && `P${card.priority}`, owner].filter(Boolean);
  const title = (id: string) => board.cards.find((c) => c.id === id)?.title ?? id;
  const relations = board.relations.filter((r) => r.from === card.id || r.to === card.id);
  const fields = board.fields
    .map((f) => ({ f, text: fieldText(board, f, card.fields[f.id]) }))
    .filter(({ text }) => text !== '');
  return (
    <>
      <div className={marks ? 'back-content has-marks' : 'back-content'} ref={box}>
        <div className="back-inner" ref={inner}>
          <div className="back-title">{card.title}</div>
          {meta.length > 0 && <div className="back-meta">{meta.join(' · ')}</div>}
          {codeState?.type && (
            <>
              <TypeFace
                part="Back"
                codeType={codeState.codeType}
                type={codeState.type}
                card={card}
                board={board}
                zoom="close"
              />
              <dl className="back-fields" data-testid="back-type-fields">
                {codeState.type.manifest.fields.map((f) => {
                  const value = dataOf(card, codeState.codeType)[f.id];
                  return value == null || value === '' ? null : (
                    <div key={f.id}>
                      <dt>{f.name}</dt>
                      <dd>{String(value)}</dd>
                    </div>
                  );
                })}
              </dl>
            </>
          )}
          {codeState?.unavailable && (
            <div className="back-meta" data-testid="back-type-unavailable">
              type unavailable: its data is kept as it was
            </div>
          )}
          {card.description && <p className="back-desc">{card.description}</p>}
          {fields.length > 0 && (
            <dl className="back-fields">
              {fields.map(({ f, text }) => (
                <div key={f.id}>
                  <dt>{f.name}</dt>
                  <dd>{text}</dd>
                </div>
              ))}
            </dl>
          )}
          {card.link && <div className="back-link">{card.link}</div>}
          {card.external && (
            <div className="back-external" data-testid={`ext-back-${card.id}`}>
              {externalName(card.external)}
              {card.external.exportedVersion !== null || card.external.importedVersion !== null
                ? ` · ${card.external.exportedVersion !== null ? 'exported' : 'imported'} ${formatStamp(card.external.syncedAt)}`
                : ''}
              <div className="back-link">{card.external.url}</div>
            </div>
          )}
          {card.syncMarks?.length ? (
            <div className="back-sync" data-testid={`sync-back-${card.id}`}>
              {card.syncMarks
                .map((m) => `${m.kind === 'conflict' ? 'Sync conflict' : 'Not synced'}: ${m.field}`)
                .join(' · ')}
            </div>
          ) : null}
          {relations.length > 0 && (
            <ul>
              {relations.map((r) => {
                const out = r.from === card.id;
                const type = board.relationTypes.find((t) => t.id === r.typeId);
                const other = title(out ? r.to : r.from);
                return (
                  <li key={r.id}>
                    {type ? relationReading(type, out ? 'from' : 'to', other) : `${r.typeId} ${other}`}
                  </li>
                );
              })}
            </ul>
          )}
          {card.notes.length > 0 && (
            <ul>
              {card.notes.map((n) => (
                <li key={n.id}>
                  <b>{authorLabel(board, n.by)}:</b> {n.text}
                </li>
              ))}
            </ul>
          )}
          <div className="back-prov">{provenanceText(board, card)}</div>
        </div>
      </div>
      {marks && <div className="back-marks">{marks}</div>}
    </>
  );
}
