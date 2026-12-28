import { boardFrameSize } from '../layout';
import { achieveSteps, checkValueCardLinks, dropLinkSteps } from '../settle';
import type { BoardType } from './api';

/** The type of every board that exists today: all core commands, value-card links and goals, no cross-board limits. */
export const mainBoardType: BoardType = {
  id: 'main',
  name: 'Board',
  commands: 'core',
  layout: { frameSize: boardFrameSize },
  checkWrite: checkValueCardLinks,
  settle: [dropLinkSteps, achieveSteps],
  growsLanes: true,
  crossBoard: {
    cloneTo: 'any',
    cloneFrom: 'any',
    transferTo: 'any',
    transferFrom: 'any',
    linkTo: 'any',
    linkFrom: 'any',
  },
};
