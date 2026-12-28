import { boardFrameSize } from '../layout';
import { applyStoryMapCommand, initStoryMap, slotErrors, vetoLinkedWrite } from '../storyMap';
import type { BoardType } from './api';

/** The first board type besides `main`: columns of initiatives, one card per invisible slot (see the story map design). */
export const storyMapBoardType: BoardType = {
  id: 'story-map',
  name: 'Story map',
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
    // cards and notes; card.create only into an empty slot (the slot invariant), storyMap.add inserts and pushes
    'card.create',
    'card.setStatus',
    'card.toggleDone',
    'card.move',
    'card.delete',
    'card.restore',
    'note.add',
    'note.remove',
    'note.restore',
    // its one lane and its columns' look; columns come and go through storyMap.addColumn and storyMap.removeColumn
    'lane.update',
    'zone.update',
    'zone.move',
    // a host of clones (PR 9's rule); clone.add is left out: its clones are only made by a release
    'clone.move',
    'clone.remove',
    'clone.restore',
    'clone.noted',
    'clone.repoint',
    // its own
    'storyMap.add',
    'storyMap.place',
    'storyMap.setSlice',
    'storyMap.addColumn',
    'storyMap.removeColumn',
    'storyMap.release',
    'storyMap.unrelease',
    // a card sent from a brainstorm board arrives in a slot, and leaves again on its undo (brainstorm §8)
    'card.arrive',
    'card.depart',
  ],
  layout: { frameSize: boardFrameSize },
  init: initStoryMap,
  apply: applyStoryMapCommand,
  validate: slotErrors,
  vetoLinked: vetoLinkedWrite,
  crossBoard: {
    cloneTo: ['brainstorm'],
    cloneFrom: ['main'],
    transferTo: ['main'],
    transferFrom: ['brainstorm'],
    linkTo: [],
    linkFrom: [],
  },
};
