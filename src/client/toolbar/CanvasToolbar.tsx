import { Panel } from '@xyflow/react';
import { useContext } from 'react';
import type { Board, Id } from '../../shared/types';
import { CanvasToolsContext } from '../canvas/boardContexts';
import { useAnimationsSetting } from '../effects/useCelebrations';
import { PresenceBar } from '../live/PresenceBar';
import type { PresenceStore } from '../live/PresenceStore';
import { AccountBadge } from '../settings/Account';
import { Breadcrumb } from './Breadcrumb';
import { CanvasListContext } from './canvasList';
import { NewBoardButton } from './NewBoardButton';

const NO_IDS: ReadonlySet<Id> = new Set();

/** "+ Area", for those who may arrange the canvas; it waits while a check-in walk is on, as boards do not move then. */
export function AddAreaButton() {
  const { addArea, walking } = useContext(CanvasToolsContext);
  if (!addArea) return null;
  return (
    <button
      type="button"
      data-testid="add-area"
      disabled={walking}
      title={walking ? 'Areas are not added during a check-in' : 'Add an area to group boards'}
      onClick={addArea}
    >
      + Area
    </button>
  );
}

/** "Canvas admins", for those who may manage the canvas: opens the dialog that says who runs it. */
export function CanvasAdminsButton() {
  const { openCanvasAdmins } = useContext(CanvasToolsContext);
  if (!openCanvasAdmins) return null;
  return (
    <button
      type="button"
      data-testid="open-canvas-admins"
      aria-haspopup="dialog"
      title="Who runs this canvas"
      onClick={openCanvasAdmins}
    >
      Canvas admins
    </button>
  );
}

/** "Views": opens the canvas's view picker (V) with every view; it rests during a check-in walk, which owns the camera. */
export function ViewsButton() {
  const { toggleViews, viewsOpen, walking } = useContext(CanvasToolsContext);
  if (!toggleViews) return null;
  return (
    <button
      type="button"
      data-testid="views-button"
      data-views-toggle=""
      aria-haspopup="dialog"
      aria-expanded={!!viewsOpen}
      disabled={walking}
      title={walking ? 'Views rest during a check-in walk' : 'Jump to a view (V)'}
      onClick={toggleViews}
    >
      Views
    </button>
  );
}

/**
 * The canvas's own toolbar: where I am (the breadcrumb), what the canvas offers (+ Board, + Area, Canvas admins,
 * Views, Animations), who is here, my account, and the focused board's notice. The board's own actions are on its
 * frame (`BoardDecorator`).
 */
export function CanvasToolbar({
  canvasId,
  focused,
  notice,
  presence,
  onFitBoard,
  onCreated,
}: {
  canvasId: Id;
  focused: Board | null;
  /** The focused board's notice: its refusals, and those other boards send it. */
  notice: string | null;
  /** Who is on the focused board. */
  presence: PresenceStore | null;
  onFitBoard: () => void;
  onCreated: (board: Board) => void;
}) {
  const canvases = useContext(CanvasListContext);
  const { boardIds } = useContext(CanvasToolsContext);
  const [animations, setAnimations] = useAnimationsSetting();
  return (
    <Panel position="top-left" className="toolbar" data-testid="canvas-toolbar" data-canvas-toolbar="">
      <Breadcrumb canvasId={canvasId} canvases={canvases} board={focused} onFitBoard={onFitBoard} />
      <NewBoardButton canvasId={canvasId} taken={boardIds ?? NO_IDS} onCreated={onCreated} />
      <AddAreaButton />
      <CanvasAdminsButton />
      <ViewsButton />
      <button type="button" aria-pressed={animations} onClick={() => setAnimations(!animations)}>
        {`Animations: ${animations ? 'on' : 'off'}`}
      </button>
      {presence && <PresenceBar store={presence} />}
      <AccountBadge />
      {notice && <span className="error">{notice}</span>}
    </Panel>
  );
}
