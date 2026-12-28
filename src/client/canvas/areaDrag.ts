import { applyCanvasCommand, type CanvasApplyContext, type CanvasCommand, type CanvasDoc } from '../../shared/canvas';
import type { BoardFrameSize } from '../../shared/framePlacement';
import type { Actor, Id } from '../../shared/types';

const contextOf = (sizes: BoardFrameSize[], actor: Actor): CanvasApplyContext => ({
  actor,
  now: '',
  boards: sizes,
  boardCount: sizes.length,
  lanesOf: () => null,
  newId: () => 'dry-run',
});

/**
 * Whether the server would take `command`: it runs the server's own command logic on a copy of the doc, with the
 * boards as stored (`sizes`). Null when it passes, else the server's message.
 */
export function dryRun(doc: CanvasDoc, sizes: BoardFrameSize[], command: CanvasCommand, actor: Actor): string | null {
  try {
    applyCanvasCommand(doc, command, contextOf(sizes, actor));
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

/**
 * The doc as it is once the drops still waiting on the server are in, in the order they were sent: what the canvas
 * draws meanwhile, so a board that left an area is no longer drawn in it and an area it joined has grown. A drop the
 * doc no longer takes is left out (the server is about to refuse it). The doc itself when nothing is waiting.
 */
export function afterDrops(
  doc: CanvasDoc,
  sizes: BoardFrameSize[],
  commands: readonly CanvasCommand[],
  actor: Actor,
): CanvasDoc {
  let out = doc;
  for (const command of commands) {
    try {
      out = applyCanvasCommand(out, command, contextOf(sizes, actor)).doc;
    } catch {
      // Left out: the doc is drawn without it.
    }
  }
  return out;
}

/**
 * What a refusal says on the canvas (the design's notices). `loose`: the refused command was a `canvas.placeBoard` onto
 * open canvas (`areaId` null), where meeting an area means the board belongs inside it or clear of it.
 */
export function dropNotice(message: string, ctx: { loose: boolean }): string {
  if (message.includes('would overlap board')) return "Boards can't overlap";
  if (message.includes('would overlap area'))
    return ctx.loose ? 'Drop a board inside an area or clear of it' : "Areas can't overlap";
  if (message.includes('is not inside area')) return 'That area has moved';
  return message;
}

/** What a refused canvas undo or redo says on the canvas: the same notices as a drop, after `Can't undo:`. */
export function canvasUndoNotice(verb: 'undo' | 'redo', reason: string, command: CanvasCommand): string {
  const loose = command.type === 'canvas.placeBoard' && (command.areaId ?? null) === null;
  return `Can't ${verb}: ${dropNotice(reason, { loose })}`;
}

/**
 * What letting go of an area at `at` (its new top left) asks of the server: one `area.move` (rounded, as the server
 * stores it), a refusal with its notice when the server would refuse it, or null when the area did not move.
 */
export function areaDrop(
  doc: CanvasDoc,
  sizes: BoardFrameSize[],
  areaId: Id,
  at: { x: number; y: number },
  actor: Actor,
): CanvasCommand | { refused: string } | null {
  const area = doc.areas.find((a) => a.id === areaId);
  if (!area) return null;
  // `+ 0`: no negative zero, like the server.
  const x = Math.round(at.x) + 0;
  const y = Math.round(at.y) + 0;
  if (area.x === x && area.y === y) return null;
  const command: CanvasCommand = { type: 'area.move', areaId, x, y };
  const refusal = dryRun(doc, sizes, command, actor);
  return refusal === null ? command : { refused: dropNotice(refusal, { loose: false }) };
}
