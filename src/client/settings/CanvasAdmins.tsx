import { useRef } from 'react';
import type { CanvasCommand, CanvasDoc } from '../../shared/canvas';
import { Cross } from '../canvas/CardEditor';
import '../canvas/CardModal.css';
import { useModal } from '../canvas/useModal';
import './BoardSettings.css';
import { PeopleList, usePeople } from './PeoplePicker';

interface Props {
  doc: Pick<CanvasDoc, 'id' | 'name' | 'admins'>;
  /** Sends one canvas command; rejects with the server's refusal. Not on the undo stack. */
  send: (command: CanvasCommand) => Promise<unknown>;
  onClose: () => void;
}

/** The dialog for who runs a canvas: its canvas admins. Each change is sent at once; the last admin stays. */
export function CanvasAdmins({ doc, send, onClose }: Props) {
  const dialog = useRef<HTMLDivElement>(null);
  useModal(dialog, { onEscape: onClose, onBackdrop: onClose });
  const people = usePeople();
  return (
    <div className="modal-backdrop cm-backdrop" data-no-shortcuts="">
      <div
        data-testid="canvas-admins-dialog"
        className="modal cm-modal sd-modal nowheel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="canvas-admins-title"
        tabIndex={-1}
        ref={dialog}
        style={{ width: 'min(560px, 92vw)' }}
      >
        <header className="sd-head">
          <h2 id="canvas-admins-title">Canvas admins</h2>
          <button
            type="button"
            className="cm-icon-btn cm-close"
            aria-label="Close canvas admins"
            title="Close (Esc)"
            onClick={onClose}
          >
            <Cross />
          </button>
        </header>
        <div className="sd-panel-body" style={{ padding: '8px 24px 16px', overflowY: 'auto' }}>
          <p className="pp-note">
            Canvas admins arrange {doc.name}: its areas, the placing of its boards and its shared views. They are not
            board admins.
          </p>
          <PeopleList
            label="Canvas admins"
            ids={doc.admins ?? []}
            people={people}
            rowTestId={(userId) => `canvas-admin-${userId}`}
            keepOne="A canvas keeps at least one canvas admin"
            onAdd={(userId) => send({ type: 'canvas.addAdmin', userId })}
            onRemove={(userId) => send({ type: 'canvas.removeAdmin', userId })}
          />
        </div>
      </div>
    </div>
  );
}
