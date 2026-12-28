import { Panel } from '@xyflow/react';
import { Lock, MousePointer2, RectangleHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import type { CreationTool } from './creationTool';

/**
 * The bottom-centre bar: the creation tools (Select, Card), a divider, then the zoom buttons as `children`. Card is
 * one-shot on a plain click and kept on a shift-click (a lock shows it); people who can't write see no tools.
 */
export function CreationToolbar({
  tool,
  sticky,
  onArm,
  cardDisabled,
  cardHidden,
  children,
}: {
  tool: CreationTool;
  sticky: boolean;
  onArm(tool: CreationTool, sticky: boolean): void;
  cardDisabled: boolean;
  cardHidden: boolean;
  children?: ReactNode;
}) {
  const cardOn = tool === 'card';
  if (cardHidden && !children) return null;
  return (
    <Panel position="bottom-center" className="creation-toolbar">
      {!cardHidden && (
        <>
          <div className="creation-tools">
            <button
              type="button"
              data-testid="tool-select"
              title="Select"
              aria-label="Select"
              aria-pressed={tool === 'select'}
              className={tool === 'select' ? 'active' : undefined}
              onClick={() => onArm('select', false)}
            >
              <MousePointer2 size={16} aria-hidden />
            </button>
            <button
              type="button"
              data-testid="tool-card"
              title="Card (shift-click to keep)"
              aria-label="Card"
              aria-pressed={cardOn}
              data-sticky={cardOn && sticky ? 'true' : undefined}
              className={cardOn ? 'active' : undefined}
              disabled={cardDisabled}
              onClick={(e) => (cardOn && !e.shiftKey && !sticky ? onArm('select', false) : onArm('card', e.shiftKey))}
            >
              <RectangleHorizontal size={16} aria-hidden />
              {cardOn && sticky && <Lock size={10} aria-hidden className="tool-lock" />}
            </button>
          </div>
          {children && <span className="creation-divider" aria-hidden />}
        </>
      )}
      {children}
    </Panel>
  );
}
