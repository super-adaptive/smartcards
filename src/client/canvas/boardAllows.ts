import { BUILT_IN_BOARD_TYPES, boardTypeOf, MAIN_BOARD_TYPE, typeAllows } from '../../shared/boardTypes/registry';
import type { Board } from '../../shared/types';

/**
 * Whether the board's type accepts the command type: the client hides the controls it would only be refused for. A type
 * this build doesn't know is drawn as `main`, as its frame is.
 */
export function boardAllows(board: Pick<Board, 'type'>, commandType: string): boolean {
  const type = BUILT_IN_BOARD_TYPES.get(boardTypeOf(board)) ?? BUILT_IN_BOARD_TYPES.get(MAIN_BOARD_TYPE);
  return !type || typeAllows(type, commandType);
}
