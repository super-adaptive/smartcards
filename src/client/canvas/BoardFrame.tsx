import type { Node, NodeProps } from '@xyflow/react';
import { memo, useContext, useRef, useState } from 'react';
import { boardAccessOf } from '../../shared/boardAccess';
import { FRAME_MARGIN, FRAME_TITLE_H } from '../../shared/layout';
import type { Id } from '../../shared/types';
import { CelebrationContext } from '../effects/useCelebrations';
import { FrameRenameContext, frameOffset, PeopleContext, StoryMainsContext } from './boardContexts';
import { LodContext } from './CardNode';
import { ValueCardFocusContext } from './LaneHeader';
import { LaneLayer } from './LaneLayer';
import { type BoardScope, useBoardScope } from './scopes';
import './BoardFrame.css';
import '../storyMap/StoryMap.css';

export type BoardFrameData = { boardId: Id };
export type BoardFrameNode = Node<BoardFrameData, 'board'>;

const laneOf = (s: BoardScope) => s.lane;
const celebratingOf = (s: BoardScope) => s.celebrating;
const vcFocusOf = (s: BoardScope) => s.vcFocus;
const titleOf = (s: BoardScope) => s.board.title;
const writesOf = (s: BoardScope) => s.writes;
// A string, so the frame renders again only when the board admins change (the selector runs on every scope).
const adminsOf = (s: BoardScope) => boardAccessOf(s.board).admins.join('\n');

/**
 * Who runs the board, after the title: the first board admin's name, and `+N` for the others. Text only: the admins are
 * set in Board settings. A board without admins, or whose first admin is not known yet, shows nothing.
 */
function OwnerChip({ boardId }: { boardId: Id }) {
  const admins = useBoardScope(boardId, adminsOf);
  return <OwnerChipView boardId={boardId} admins={admins ? admins.split('\n') : []} testId="frame-owner" />;
}

/** The chip itself, from the admin ids: a board tile shows the same one. */
export function OwnerChipView({ boardId, admins, testId }: { boardId: Id; admins: readonly Id[]; testId: string }) {
  const people = useContext(PeopleContext);
  const first = people.get(admins[0] ?? '')?.name;
  if (first === undefined) return null;
  const others = admins.length - 1;
  const names = admins.map((id) => people.get(id)?.name ?? id).join(', ');
  return (
    <span className="board-frame-owner" data-testid={`${testId}-${boardId}`} title={names}>
      {others > 0 ? `${first} +${others}` : first}
    </span>
  );
}

/** The title edited in place: Enter or leaving the field saves a changed, non-empty name, Esc cancels. */
function TitleInput({ boardId, title, done }: { boardId: Id; title: string; done: () => void }) {
  const writes = useBoardScope(boardId, writesOf);
  const [draft, setDraft] = useState(title);
  const finished = useRef(false);
  const finish = (commit: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const next = draft.trim();
    // Through the board's undoable path, so ⌘Z puts the old name back; its errors show in the toolbar.
    if (commit && next && next !== title) writes?.current.run({ type: 'config.update', patch: { title: next } });
    done();
  };
  return (
    <input
      className="board-frame-rename nodrag nopan"
      data-testid={`board-frame-rename-${boardId}`}
      data-no-shortcuts=""
      aria-label="Board name"
      value={draft}
      maxLength={200}
      // biome-ignore lint/a11y/noAutofocus: the user just asked to rename this board
      autoFocus
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => finish(true)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        else if (e.key === 'Escape') finish(false);
      }}
    />
  );
}

/**
 * A board's frame: its title bar (with its admin at Mid and Close) and, at Mid and Close, its lanes, columns and lane headers (the Far layer draws them
 * at Far). Its cards are child nodes, drawn above it; its size is the node's.
 */
export const BoardFrame = memo(function BoardFrame({ data }: NodeProps<BoardFrameNode>) {
  const { boardId } = data;
  const title = useBoardScope(boardId, titleOf);
  const lane = useBoardScope(boardId, laneOf);
  const celebrating = useBoardScope(boardId, celebratingOf);
  const vcFocus = useBoardScope(boardId, vcFocusOf);
  const lod = useContext(LodContext);
  const main = useContext(StoryMainsContext).get(boardId);
  const rename = useContext(FrameRenameContext);
  if (!lane || !celebrating || !vcFocus) return null;
  const story = lane.board.storyMap !== undefined;
  const offset = frameOffset(lane.board);
  return (
    <div
      className={`${lod === 'far' ? 'board-frame far' : 'board-frame'}${lane.board.brainstorm ? ' brainstorm' : ''}`}
      data-testid={`board-frame-${boardId}`}
    >
      {/* The handle that moves the board; at Far the Far layer draws the title under it. */}
      <div
        className={story && lod !== 'far' ? 'board-frame-title story' : 'board-frame-title'}
        style={{ height: FRAME_TITLE_H, paddingLeft: FRAME_MARGIN }}
      >
        {rename.boardId === boardId ? (
          <TitleInput boardId={boardId} title={title ?? ''} done={rename.done} />
        ) : (
          <span className="board-frame-name">{title}</span>
        )}
        {story && lod !== 'far' && (
          <span className="story-map-frame" data-testid={`story-map-frame-${boardId}`}>
            {main ? `Story map · ${main.title}` : 'Story map'}
          </span>
        )}
        {lod !== 'far' && <OwnerChip boardId={boardId} />}
      </div>
      {lod !== 'far' && (
        <CelebrationContext.Provider value={celebrating}>
          <ValueCardFocusContext.Provider value={vcFocus}>
            <div className="board-frame-lanes" style={{ left: offset.x, top: offset.y }}>
              <LaneLayer {...lane} />
            </div>
          </ValueCardFocusContext.Provider>
        </CelebrationContext.Provider>
      )}
    </div>
  );
});
