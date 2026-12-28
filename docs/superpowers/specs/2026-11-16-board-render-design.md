# Board render (#56)

A board, or one lane of it, as SVG or PNG, so an agent (or anyone) can look at a layout without a browser. Ticket #56
holds the requirements; this records the design and the decisions taken without the owner (marked **D**).

- `renderBoardSvg(board, { laneId?, problems? })` in `src/shared/render/boardSvg.ts`: pure, from the board data and
  `src/shared/layout.ts` only. Lane bands (alternating), lane titles and goals in the value column, the column header
  row and column tints, cards as rounded rects in their status colour with up to two lines of title, relations as
  straight lines between card centres in the type's colour and dash, and with `problems` the cards of
  `layoutProblems` (#47) outlined in red plus a one-line legend. All text is XML-escaped.
- `src/shared/palette.ts` holds the light theme's colours; `styles.css` keeps its CSS variables and `palette.test.ts`
  fails when the two disagree.
- PNG through `@resvg/resvg-wasm` (WebAssembly, no native build) with DejaVu Sans from `dejavu-fonts-ttf` (Bitstream
  Vera licence, free to redistribute), loaded once per process with `node:fs` so it works under Bun and Vitest.
- `GET /api/boards/:id/render?format=png|svg&lane=&scale=0.25–2&problems=0|1`: `read` on the board; `nosniff`, a
  `default-src 'none'` CSP and `no-store`; the longer side is capped at 4,000 px, the scale used is in `X-Render-Scale`.
- MCP `render_board { board, lane?, scale? (default 0.5), problems? }`, a read tool answering one `image/png` content
  block; the `tools/call` wrapper passes an image result through and sends everything else as JSON text, as before.
- **D1:** a story map is drawn like any board (its one lane, its columns, its cards in their slots), without slot
  semantics; good enough to see it.
- **D2:** the PNG default scale over MCP is 0.5, so a typical board stays a small image in an agent's context.
