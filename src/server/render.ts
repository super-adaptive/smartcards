// Board rendering (#56): the shared SVG, and the same as PNG through resvg (WebAssembly, so no native build under
// Bun). resvg-wasm sees no system fonts, so one font travels with the server: DejaVu Sans (Bitstream Vera licence,
// free to redistribute) from the dejavu-fonts-ttf package.

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import { type RenderOptions, renderBoardSvg } from '../shared/render/boardSvg';
import type { Board } from '../shared/types';

/** The longer side of a rendered PNG, in pixels; a larger scale is lowered to fit. */
export const MAX_RENDER_PX = 4000;
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 2;

const require = createRequire(import.meta.url);
let ready: Promise<Uint8Array> | null = null;

/** Loads the wasm and the font once per process. */
function load(): Promise<Uint8Array> {
  ready ??= (async () => {
    await initWasm(await readFile(require.resolve('@resvg/resvg-wasm/index_bg.wasm')));
    return new Uint8Array(await readFile(require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf')));
  })();
  return ready;
}

export interface Rendered {
  body: Uint8Array | string;
  contentType: 'image/png' | 'image/svg+xml';
  /** The scale used: the one asked for, or lower to keep within `MAX_RENDER_PX`. */
  scale: number;
}

export async function renderBoard(
  board: Board,
  format: 'svg' | 'png',
  scale: number,
  opts: RenderOptions,
): Promise<Rendered> {
  const { svg, width, height } = renderBoardSvg(board, opts);
  const fitted = Math.min(scale, MAX_RENDER_PX / Math.max(width, height, 1));
  if (format === 'svg') return { body: svg, contentType: 'image/svg+xml', scale: fitted };
  const font = await load();
  const resvg = new Resvg(svg, {
    fitTo: { mode: 'zoom', value: fitted },
    font: { fontBuffers: [font], defaultFontFamily: 'DejaVu Sans', loadSystemFonts: false },
  });
  const png = resvg.render().asPng();
  return { body: png, contentType: 'image/png', scale: fitted };
}
