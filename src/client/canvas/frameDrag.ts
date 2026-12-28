import { areaAt } from '../../shared/areas';
import { type CanvasCommand, type CanvasDoc, placementOf } from '../../shared/canvas';
import type { BoardFrameSize } from '../../shared/framePlacement';
import type { Actor, Id } from '../../shared/types';
import { dropNotice, dryRun } from './areaDrag';

/**
 * What letting go of a board's frame at `at` (its new top left, on the canvas) asks of the server: one
 * `canvas.placeBoard` (rounded, as the server stores it) into the area under that corner, or onto open canvas
 * (`areaId` null); a refusal with its notice when the server would refuse it (checked by its own command logic, with
 * `sizes` the boards as stored); or null when the board did not move.
 */
export function frameDrop(
  doc: CanvasDoc,
  sizes: BoardFrameSize[],
  boardId: Id,
  at: { x: number; y: number },
  actor: Actor,
): CanvasCommand | { refused: string } | null {
  if (!sizes.some((s) => s.id === boardId)) return null;
  // `+ 0`: no negative zero, like the server.
  const x = Math.round(at.x) + 0;
  const y = Math.round(at.y) + 0;
  const now = placementOf(doc, sizes).get(boardId);
  if (now && now.x === x && now.y === y) return null;
  // The frame's top-left corner decides the area, as on the server (design call 3).
  const areaId = areaAt(doc, { x, y })?.id ?? null;
  const command: CanvasCommand = { type: 'canvas.placeBoard', boardId, x, y, areaId };
  const refusal = dryRun(doc, sizes, command, actor);
  return refusal === null ? command : { refused: dropNotice(refusal, { loose: areaId === null }) };
}
