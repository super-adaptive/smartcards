import {
  applyBrainstormCommand,
  BRAINSTORM_TYPE,
  IDEAS_LANE,
  initBrainstorm,
  ownStickyWrite,
  pruneProposals,
  refuseArchived,
  themeWrite,
  VIEWER_WRITE_COMMANDS,
} from '../brainstorm';
import { boardFrameSize } from '../layout';
import type { Board } from '../types';
import type { BoardType } from './api';

/** The third board type: a free surface of stickies with proposed themes (see the brainstorm design). */
export const brainstormBoardType: BoardType = {
  id: BRAINSTORM_TYPE,
  name: 'Brainstorm',
  commands: [
    // required (PR 7 call 7)
    'batch',
    'board.addAdmin',
    'board.removeAdmin',
    'board.addEditor',
    'board.removeEditor',
    'board.setEditing',
    'board.retireLegacy',
    'board.delete',
    'board.restore',
    'card.update',
    'config.update',
    // stickies and themes are cards on its one lane; moving them to a story map or main board is a transfer
    'card.create',
    'card.move',
    'card.delete',
    'card.restore',
    'card.moveToBoard',
    'card.moveBack',
    'note.add',
    'note.remove',
    'note.restore',
    // its one lane may grow; lanes and columns are not made, ordered or deleted
    'lane.update',
    'lane.growUp',
    // a host of clones (PR 9's rule); clone.add is left out: its clones are only made by a send
    'clone.move',
    'clone.remove',
    'clone.restore',
    'clone.noted',
    'clone.repoint',
    // its own
    'brainstorm.propose',
    'brainstorm.withdraw',
    'brainstorm.reject',
    'brainstorm.restoreProposal',
    'brainstorm.prune',
    'brainstorm.accept',
    'brainstorm.unaccept',
    'brainstorm.breakOpen',
    'brainstorm.regather',
    'brainstorm.archive',
    'brainstorm.restore',
  ],
  layout: { frameSize: boardFrameSize },
  init: initBrainstorm,
  apply: applyBrainstormCommand,
  settle: [pruneProposals],
  growsLanes: true,
  // An archived board is read-only for every role; only its restore and the server's clone entries land (§9).
  checkWrite: refuseArchived,
  // A board viewer adds stickies and edits, moves, deletes and restores their own (spec §5, call 7).
  viewerWrites: { commands: VIEWER_WRITE_COMMANDS, mayWrite: ownStickyWrite },
  // Editing, moving or deleting a theme is the facilitator's (spec §5, R14).
  adminWrites: themeWrite,
  validate(board: Board) {
    const only = board.lanes.length === 1 && board.lanes[0]?.id === IDEAS_LANE;
    return [
      ...(only ? [] : [`a "${BRAINSTORM_TYPE}" board has exactly one lane, "${IDEAS_LANE}"`]),
      ...(board.zones.length === 0 ? [] : [`a "${BRAINSTORM_TYPE}" board has no columns`]),
    ];
  },
  // A send is a move that leaves a clone of the card where it was (§8, call 10).
  leavesCloneOnMove: true,
  crossBoard: {
    cloneTo: [],
    cloneFrom: ['main', 'story-map'],
    transferTo: ['main', 'story-map'],
    transferFrom: [],
    linkTo: [],
    linkFrom: [],
  },
};
