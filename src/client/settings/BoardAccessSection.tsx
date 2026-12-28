import { useState } from 'react';
import { boardAccessOf, type Editing } from '../../shared/boardAccess';
import type { Board, Command } from '../../shared/types';
import { errorText } from '../api';
import { PeopleList, usePeople } from './PeoplePicker';

interface Props {
  id: string;
  board: Board;
  /** Sends an undoable command; rejects with the server's message when refused. */
  exec: (command: Command) => Promise<unknown>;
  active: boolean;
}

const EDITING: { value: Editing; label: string }[] = [
  { value: 'everyone', label: 'Everyone may edit' },
  { value: 'named', label: 'Named editors only' },
];

/**
 * Who may edit the board and who runs it: the editing rule, the board admins and, when only named editors may edit,
 * the named editors. Every change is sent at once, one at a time (there is nothing to save), and the server's
 * refusals are said in place. Board admins edit it; the board's own access comes live through the board feed.
 */
export function BoardAccessSection({ id, board, exec, active }: Props) {
  const access = boardAccessOf(board);
  const people = usePeople();
  const [error, setError] = useState<string | null>(null);
  const setEditing = async (editing: Editing) => {
    setError(null);
    try {
      await exec({ type: 'board.setEditing', editing });
    } catch (e) {
      setError(errorText(e as Error));
    }
  };
  return (
    <section role="tabpanel" id={`settings-panel-${id}`} aria-label="Access" hidden={!active} className="sd-panel">
      <header className="sd-panel-head">
        <h3>Access</h3>
        <p>Who may edit this board and who runs it. Everyone signed in can read it.</p>
      </header>
      <div className="sd-panel-body">
        <fieldset className="pp-radios">
          <legend>Editing</legend>
          {EDITING.map((o) => (
            <label key={o.value}>
              <input
                type="radio"
                name={`editing-${board.id}`}
                checked={access.editing === o.value}
                onChange={() => setEditing(o.value)}
              />
              {o.label}
            </label>
          ))}
        </fieldset>
        {error && (
          <p role="alert" className="sd-error">
            {error}
          </p>
        )}
        <PeopleList
          label="Board admins"
          ids={access.admins}
          people={people}
          rowTestId={(userId) => `admin-row-${userId}`}
          keepOne="A board keeps at least one board admin"
          onAdd={(userId) => exec({ type: 'board.addAdmin', userId })}
          onRemove={(userId) => exec({ type: 'board.removeAdmin', userId })}
        />
        <PeopleList
          label="Named editors"
          ids={access.editors}
          people={people}
          rowTestId={(userId) => `editor-row-${userId}`}
          onAdd={(userId) => exec({ type: 'board.addEditor', userId })}
          onRemove={(userId) => exec({ type: 'board.removeEditor', userId })}
        />
        {access.editing === 'everyone' && (
          <p className="pp-note">Named editors are only needed while editing is limited to them.</p>
        )}
      </div>
    </section>
  );
}
