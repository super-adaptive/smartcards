import { Component, type ReactNode } from 'react';
import type { FaceProps } from '../../shared/cardTypes/api';
import type { Board, Card, Id } from '../../shared/types';
import { dataOf, type LoadedClientType } from './useCardTypes';

/** A face that throws must not take the card down with it: the generic body shows instead. */
class FaceBoundary extends Component<{ fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: Error) {
    console.error('card type face failed', error);
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

interface Props {
  part: 'Front' | 'Back';
  codeType: Id;
  type: LoadedClientType;
  card: Card;
  board: Board;
  zoom: FaceProps['zoom'];
  /** Shown when the type has no such face or its face fails. */
  fallback?: ReactNode;
}

/** Renders one face of a code type for a card, or the fallback. Derived values are computed here, once per render. */
export function TypeFace({ part, codeType, type, card, board, zoom, fallback = null }: Props) {
  const Face = type.face?.[part];
  if (!Face) return <>{fallback}</>;
  const data = dataOf(card, codeType);
  let derived: FaceProps['derived'] = {};
  try {
    derived = type.behavior.derive?.({ card, board, data }) ?? {};
  } catch (e) {
    console.error(`card type ${codeType} derive failed`, e);
    return <>{fallback}</>;
  }
  return (
    <FaceBoundary fallback={fallback}>
      <Face card={card} board={board} data={data} derived={derived} zoom={zoom} />
    </FaceBoundary>
  );
}
