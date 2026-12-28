# Phase 4 · Navigation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A newcomer finds their way round the room. The app opens on an **Overview** of canvases (with a Users tab for the
organisation admin). A breadcrumb leads back from every canvas. Boards are made on the canvas ("+ Board", "New board
here"). Board actions sit on a **decorator** on the focused board's frame, not in the global toolbar. Every object has a
right-click **context menu**.

**Architecture:**
- **One menu component, pure menu builders.** `ContextMenu` (`src/client/interaction/ContextMenu.tsx`) renders a list
  of `MenuItem`s and handles the keyboard. What each target offers is worked out by pure functions in
  `src/client/canvas/menus.ts`, from role flags and callbacks, so role hiding is unit-tested without a canvas. One
  `ContextMenuContext` in `CanvasView` opens a single menu at a time.
- **Two toolbars.** `CanvasToolbar` (new, a React Flow `Panel` owned by `CanvasView`) holds the canvas-wide items and the
  focused board's notice. `BoardDecorator` (what's left of `BoardToolbar`) is rendered by the focused `BoardController`,
  portalled into the overlay host and placed in screen space over the frame's title bar. It is hidden at Far.
- **Two small server additions:** retype commands (`relation.retype`, `link.retype`), built the way the reverse commands
  are, and an optional `at` point on `POST /api/boards`. Board rename is the existing `config.update { title }`.
  "Remove from canvas" is the existing `canvas.unplaceBoard`.

**Tech Stack:** TypeScript, Bun, Hono, React, `@xyflow/react`, Vitest, `bun test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-10-user-review-design.md` §2.1. Roadmap:
`docs/superpowers/plans/2026-11-10-user-review-roadmap.md`, phase 4. Branch `ur/4-navigation`, from `main` at `1212ff0`.

## Rulings (pre-flight)

| # | Ruling | Why |
|---|---|---|
| N1 | "Change type ▸" is a new command per kind. `relation.retype { relationId, typeId }` is a board command (`write`); its inverse is the same command with the old type. `link.retype { linkId, typeId, via, expected?, link? }` is a canvas command built like `link.reverse`: a new write asks for consent again through `via`, so an active link may turn pending, and a put-back must match a retype the log holds. It is one undo step and keeps the same id. A twin (same type, same ends) is 409. A rejected link can't be retyped. | Owner, 2026-11-12. |
| N2 | The frame's "Remove from canvas" reads **"Move to unplaced row"** and sends `canvas.unplaceBoard`. Whoever `arrangesBoard` sees it. Nothing is deleted, and it is one canvas undo step. | Owner, 2026-11-12. |
| N3 | Rename board = `config.update { patch: { title } }` (`manageBoard`). It is edited in place on the frame title (`BoardFrame`), with Enter to commit and Esc to cancel, never in a dialog. | `title` is already in `CONFIG_PATCHABLE`. |
| N4 | "New board here" sends `POST /api/boards` with `at: { x, y }` (flow coordinates). The server places the frame's top-left at `at` when the frame meets no placed frame. Otherwise it uses today's unplaced-row slot. When the corner falls in an area, `areaId` is that area. It is one placement in the creation's canvas turn. "+ Board" in the toolbar sends no `at` (row slot, as today). | Spec: "placed at the pointer, free-space rule as today". |
| N5 | The Overview lists canvases as cards: name, `N boards`, and `Changed <formatStamp>` (or `No changes yet`). `CanvasSummary` gains `changedAt: string \| null`: the latest `at` across the canvas log and the logs of its boards. Rename (`canvas.update`) and Delete (`canvas.delete`, then Undo in a notice for 10 s via `canvas.restore`) are shown to a canvas admin. The `default` canvas has no Delete. Create follows `createCanvas`: a name only, and the creator becomes canvas admin (the server already does this). | Spec 2.1; no dialog in a gesture. |
| N6 | The Users screen moves from the Account dialog to the Overview's **Users** tab (`/?tab=users`), shown only to the organisation admin (`session.user.orgAdmin`). The account menu's "Users" item links there. The Account dialog keeps My tokens and Change password. | Spec: "The organisation admin has a Users tab here". |
| N7 | Breadcrumb `Overview › <canvas> › <board>` at the left of `CanvasToolbar`. "Overview" is a link to `/`. The canvas name opens a menu (the `ContextMenu` component) listing the other canvases, which replaces the `CanvasSwitcher` select. The board segment is the focused board's title (`.toolbar strong` is kept for the existing specs), and clicking it fits the board. | Spec 2.1 (call). |
| N8 | `CanvasToolbar`: breadcrumb, + Board (when `createsBoard`), + Area, Canvas admins, Views, Animations, presence, account, and the focused board's notice `span.error`. `BoardDecorator`: + Lane, + Column, story column, Story map, Filters, Settings, Requests, Check-in, Board views. "Board views" opens the `ViewPicker` limited to board-scope views of this board. The global Views keeps every view. | Spec lists both sets. The notice stays global so `.toolbar .error` holds at Far too. |
| N9 | The decorator sits on the focused frame's title bar, right-aligned, in screen space (fixed size at Mid and Close). It is placed with `rf.flowToScreenPosition` of the frame's top-right corner and re-read from `useStore(s => s.transform)`. It renders nothing at Far (`LodContext === 'far'`). **As built (final review):** it sits just above the frame, its bottom on the frame's top edge and its left on the frame's left edge, clamped inside the pane at both sides, 28 px tall; it follows the camera from the store subscription (its own transform, no render), and docks under the canvas toolbar's measured bottom and an open Filters bar's (a ResizeObserver; `TOOLBAR_BOTTOM` 56 px is only the fallback; a board opens `DECORATOR_H` lower so the docked bar covers no lane title) while its frame is on the pane but its top is above that. Hidden at Far and while the frame is off the pane. Only the focused board renders one. | Spec 2.1 (call); perf: one small component per transform tick. |
| N10 | Gestures: `cardPointerAction` gains `'contextMenu'`. A `contextmenu` event with `button === 2` opens the context menu (ctrlKey or not). A `contextmenu` with `button === 0 && ctrlKey` (macOS ⌃-click) keeps the status pop-up on a card and the type pop-up on a link. Any other target's `contextmenu` always calls `preventDefault` and opens that target's menu. A menu with no items is not shown. | Spec: "only a secondary-button click opens the context menu". |
| N11 | Menu entries, phase 4 (spec table minus phase 5's Move/Clone to board): **Canvas** New board here, New area here, Fit canvas, Save view…; **Frame** Rename, + Lane, + Column, Settings, Access…, Start check-in, Fit board, Move to unplaced row; **Area** Edit… (opens `AreaEditor`), Fit area (camera), Remove; **Lane** Rename, New card here, Remove lane; **Card** Open, History, Set status ▸, Toggle done, Highlight chain, Delete; **Clone** Go to source, Move clone ▸ (lanes of the host board), Remove clone; **Link/relation line** Change type ▸, Reverse direction, Remove, and Approve/Reject on a pending link the viewer may decide. Hidden: anything the role or `boardAllows` refuses. During a check-in walk: New area here, Save view… and jumps (Go to source) are hidden, as their buttons are disabled today. | Spec table; phase 5 adds the Move/Clone entries. |
| N12 | Card **Delete** from the menu sends `card.delete` at once (⌘Z undoes it); no confirm. **History** opens the card editor on its History tab (`CardEditor` gains `initialTab?: CardTab`). **Highlight chain** selects the card, which already drives the chain. **Move clone ▸ <lane>** sends `clone.move` to that lane at the clone's current x, with y at the lane's top plus `FRAME_MARGIN`, and the zone kept. | No dialog in a meeting. |

## Global Constraints

- The server is the only writer; every change goes through the API and is logged with its actor; ids are stable.
- Role checks go through `src/server/auth/authorize.ts` (REST, MCP, socket), checked again in the queue turn.
  `relation.retype` maps to `write` in `src/shared/permissions.ts`. `link.retype` gets a `linkNeed` branch identical
  to `link.reverse`'s, except that the end at `via` is the link's own end and not the swapped one.
- Lock order unchanged: a canvas turn may hold several board queues; a board turn never awaits the canvas queue.
- No new stored record, so storage backends and `migrate-storage` are untouched. `changedAt` is computed.
- Meeting gestures never need a dialog: ⌥-click toggles Done, ⌃-click opens the status pop-up, N creates a card, ⌘Z undoes.
- p95 frame time < 50 ms in every performance spec, first attempt, never raised.
- Nothing on a card's front shows on its back (`e2e/card-faces.spec.ts` keeps passing; no face changes here).
- UI text, docs and comments in English; 24-hour times (`formatStamp`).
- Gate: `bun run lint`, `bun run typecheck`, `bun run test`, `bun run build`, `bun run e2e` (perf project included).
  Demo: `bun run demo navigation` at 1440×1080.

## Review Focus

1. **macOS ⌃-click** on a card or a link line still opens the status / type pop-up and never the context menu, while a
   real right-click (button 2), with or without ⌃, opens the menu. Pinned in Task 4 (unit) and Task 8 (e2e).
2. **A menu near the window edge** stays fully inside the window, and a submenu that would overflow opens to the left.
   Pinned in Task 4.
3. **A viewer** (read-only) right-clicking a card gets only Open, History and Highlight chain. On a frame they get
   Fit board. On the canvas they get Fit canvas. They never see an entry that would answer 403. Pinned in Task 6 and 7
   (builders) and Task 8 (e2e as Hannah).
4. **"New board here" over an existing frame** falls back to the unplaced-row slot instead of overlapping. Over an
   area it joins that area. Pinned in Task 2.
5. **A deleted canvas**: a `?canvas=` link to it shows `Canvas not found` with a link to the Overview (not a blank
   view), and the canvas is gone from the Overview list until it is restored. Pinned in Task 3.

---

### Task 1: Retype commands for relations and links

**Files:**
- Modify: `src/shared/types.ts` (Command union), `src/shared/commands.ts` (`relation.retype` case), `src/shared/canvas.ts`
  (`CanvasCommand`, dispatch to links), `src/shared/links.ts` (`applyRetype`), `src/shared/permissions.ts`,
  `src/server/canvasStore.ts` (`retypedLinks` beside `reversedLinks`; `CanvasApplyContext.retypedLinks`),
  `src/shared/history.ts` (`describeEntry` lines), `src/server/mcp/linkTools.ts` and `src/server/mcp/boardTools.ts`
- Test: `src/shared/commands.test.ts`, `src/shared/links.test.ts`, `src/shared/permissions.test.ts`,
  `src/shared/history.test.ts`, the MCP buntest that covers `reverse_link`

**Interfaces:**
- Produces: commands `{ type: 'relation.retype'; relationId: Id; typeId: Id }` and
  `{ type: 'link.retype'; linkId: Id; typeId: Id; via: 'from' | 'to'; expected?: CanvasLink; link?: CanvasLink }`,
  plus MCP tools `retype_relation { board, relation, type }` and `retype_link { canvas, link, type, via }`. Task 7
  sends both commands.

- [x] **Step 1: Failing tests**
  - `relation.retype changes the type and its inverse restores it`: apply to `blocks`, then to `needs`; `relations[0].typeId === 'needs'`; apply the inverse; it is `blocks` again; `cardIds` are both ends.
  - `relation.retype to an unknown type is invalid` (`CommandError` code `invalid`, message `relation type "nope" not found`).
  - `relation.retype onto a twin is a conflict` (409 code `conflict`).
  - `link.retype to the same type is invalid`: `link "<id>" already has type "<type>"`.
  - `link.retype re-asks consent`: with the link active and the consenting board set to `admin`, a retype by an editor of one end only leaves `state: 'pending'`, `approval: 'admin'`.
  - `link.retype of a rejected link is invalid`; `link.retype put-back must be logged` (an `undo` without a matching `retypedLinks` entry is `invalid`); `undo of a retype restores the old link`.
  - permissions: `relation.retype` needs `write`; `linkNeed(link.retype via 'from')` needs `write` on `link.from.boardId`.
  - history: `describeEntry` of `relation.retype` reads `Changed link type to <type name>` and `link.retype` the same.
- [x] **Step 2: Run `bunx vitest run src/shared` → the new tests FAIL.**
- [x] **Step 3: Implement.** `applyRetype` mirrors `applyReverse` (shared `commit`/put-back shape; check the type exists in `LINK_TYPES`; `checkNew(doc, { ...current, typeId }, via, ctx)`; `refuseTwin`). The server's `retypedLinks(changes, linkId)` mirrors `reversedLinks` and is passed in the apply context the same way. MCP tools follow `reverse_link` / `reverse_relation`.
- [x] **Step 4: `bunx vitest run src/shared` and `bun test src/server/mcp` → PASS.**
- [x] **Step 5: Commit** `✨ feat(links): retype a relation or a cross-board link in one step`

### Task 2: Board at a point, canvas change time, client API

**Files:**
- Modify: `src/shared/canvas.ts` (`boardSpotAt`, `CanvasSummary.changedAt`), `src/server/canvasStore.ts`
  (`createBoard` opts `at`, summary), `src/server/app.ts` (`POST /api/boards` reads `at`), `src/client/api.ts`
- Test: `src/shared/canvas.test.ts`, `src/server/canvasStore.buntest.ts` (or the existing board-creation buntest)

**Interfaces:**
- Produces: `boardSpotAt(doc: CanvasDoc, frames: ReadonlyMap<Id, Rect>, boardId: Id, at: {x:number;y:number}, size: {w:number;h:number}): { x: number; y: number; areaId: Id | null } | null` (null = taken; the caller falls back to `placementOf`).
  `createBoard(id: Id, title: string, canvasId?: Id, at?: { x: number; y: number }): Promise<Board>`;
  `createCanvas(name: string): Promise<CanvasSummary>`;
  `CanvasSummary.changedAt: string | null`.

- [x] **Step 1: Failing tests**
  - `boardSpotAt returns the point when free`, `returns null when the frame would overlap a placed frame`, `names the area its corner falls in` (`areaId` of that area), and `rounds to integers`.
  - server: `POST /api/boards with at places the board there`; `with a taken at, places it in the unplaced row`; `at must be two finite numbers` (400 `at must be { x, y } numbers`).
  - `GET /api/canvases` includes `changedAt`: null for a fresh canvas, and the time of the latest board write once a board on it changes.
- [x] **Step 2: Run them → FAIL.**
- [x] **Step 3: Implement** (the placement command carries `areaId` when `boardSpotAt` gave one; the creation stays one canvas turn).
- [x] **Step 4: `bunx vitest run src/shared/canvas.test.ts` and `bun test src/server` → PASS.**
- [x] **Step 5: Commit** `✨ feat(canvas): make a board at a point and show when a canvas last changed`

### Task 3: Overview at `/`

**Files:**
- Create: `src/client/overview/Overview.tsx`, `src/client/overview/CanvasCard.tsx`, `src/client/overview/Overview.css`,
  `src/client/overview/Overview.test.tsx`
- Delete: `src/client/CanvasPicker.tsx`, `src/client/CanvasPicker.test.tsx`
- Modify: `src/client/App.tsx` (`/` → `Overview`; `?tab=users`), `src/client/settings/Account.tsx` (Users item → link
  `/?tab=users`, the tab removed), `src/client/canvas/CanvasView.tsx` (a canvas that is missing or deleted renders
  `Canvas not found` with an Overview link); e2e that used the picker form: `e2e/canvas.spec.ts`,
  `e2e/access.spec.ts`, `e2e/board-access.spec.ts`, `e2e/access-helpers.ts`, `e2e/sign-in.spec.ts`

**Interfaces:**
- Consumes: `createCanvas`, `CanvasSummary.changedAt` (Task 2); `sendCanvasCommand` for `canvas.update`, `canvas.delete`
  and `canvas.restore`; `fetchMe(canvasId)` and `managesCanvas` for the per-canvas admin flag; `mayCreateCanvas` from
  the session's policies (add it to `src/client/canvas/roles.ts` next to `mayCreateBoard` if it isn't there).
- Produces: test ids `overview`, `canvas-card-<id>`, `new-canvas` (form: input "Canvas name", button "Create canvas"),
  `rename-canvas-<id>`, `delete-canvas-<id>`, tab buttons `Canvases` / `Users` (role `tab`).

- [x] **Step 1: Failing component tests** (`Overview.test.tsx`, with `testSession.tsx`)
  - `lists canvases with their board count and last change` (`3 boards`, `Changed 12 Nov 09:30`; `No changes yet` for null).
  - `a click on a card opens ?canvas=<id>`.
  - `New canvas is shown only when the createCanvas policy allows it`; submitting `Ops` calls `createCanvas('Ops')` and navigates to its id.
  - `rename and delete are shown to a canvas admin only`; `the default canvas has no delete`; delete shows `Deleted "<name>"` with `Undo`, which sends `canvas.restore`.
  - `the Users tab is shown to the organisation admin only` and `?tab=users` opens it.
- [x] **Step 2: `bunx vitest run src/client/overview` → FAIL.**
- [x] **Step 3: Implement**, reusing the look of the card grid from the existing picker styles (`styles.css`), and `<Users/>` from `src/client/settings/Users.tsx`. Rename is in place on the card (Enter commits, Esc cancels).
- [x] **Step 4: Update the e2e helpers.** Board creation in specs goes through the API (`seedBoard` / `POST /api/boards`) or through "+ Board" (Task 5). Where a spec tests the picker form itself (`board-access.spec.ts:165-203`), rewrite it against Overview "New canvas" plus the canvas "+ Board" under the `createBoard` / `createCanvas` policies.
- [x] **Step 5: `bunx vitest run src/client` → PASS; `bun run typecheck` clean.**
- [x] **Step 6: Commit** `✨ feat(overview): canvases and users on an overview at /`

### Task 4: ContextMenu component and the gesture rule

**Files:**
- Create: `src/client/interaction/ContextMenu.tsx`, `src/client/interaction/ContextMenu.css`,
  `src/client/interaction/ContextMenu.test.tsx`
- Modify: `src/client/interaction/gestures.ts` (+ test)

**Interfaces:**
- Produces:
  ```ts
  export interface MenuItem { id: string; label: string; onSelect?: () => void; submenu?: MenuItem[]; danger?: boolean }
  export function ContextMenu(props: { x: number; y: number; items: MenuItem[]; label: string; onClose: () => void }): JSX.Element | null
  export const ContextMenuContext: React.Context<{ open: (at: { x: number; y: number }, label: string, items: MenuItem[]) => void; close: () => void } | null>
  export function ContextMenuHost(props: { children: React.ReactNode }): JSX.Element // provides the context, renders one menu in a portal to document.body
  ```
  `cardPointerAction` returns `'statusPopup' | 'contextMenu' | 'none'`. Test ids: the menu is `role="menu"` with
  `aria-label` = `label`, and items are `role="menuitem"` with `data-testid="menu-<id>"`.

- [x] **Step 1: Failing tests**
  - `renders items as menuitems and focuses the first`; `ArrowDown/ArrowUp wrap`; `Enter selects and closes`; `Esc closes and returns focus`; `a pointerdown outside closes`.
  - `ArrowRight opens a submenu and focuses its first item; ArrowLeft returns`.
  - `clamps inside the window`: opened at (`innerWidth - 5`, `innerHeight - 5`), its rect stays within the window. `a submenu that would overflow opens to the left`.
  - `an empty item list renders nothing`; `opening a second menu closes the first`.
  - gestures: `contextmenu button 2 → contextMenu` (with and without ctrlKey); `contextmenu button 0 + ctrlKey → statusPopup` (with write), `→ none` (without write); a click keeps today's results.
- [x] **Step 2: `bunx vitest run src/client/interaction` → FAIL.**
- [x] **Step 3: Implement** (window capture listeners for Esc and outside pointerdown, as `StatusPopup` does).
- [x] **Step 4: Run → PASS.**
- [x] **Step 5: Commit** `✨ feat(menus): a keyboard-driven context menu component`

### Task 5: Canvas toolbar, breadcrumb, + Board, board decorator

**Files:**
- Create: `src/client/toolbar/CanvasToolbar.tsx`, `src/client/toolbar/Breadcrumb.tsx`, `src/client/toolbar/NewBoardButton.tsx`,
  `src/client/canvas/BoardDecorator.tsx` (the board part of `BoardToolbar.tsx`, renamed with `git mv`),
  `src/client/canvas/BoardDecorator.css`, tests beside each
- Delete: `src/client/toolbar/CanvasSwitcher.tsx` (keep `useCanvasList`; move it to `src/client/toolbar/canvasList.ts`)
- Modify: `src/client/canvas/CanvasView.tsx` (renders `CanvasToolbar`, wraps in `ContextMenuHost`, keeps the focused
  board's notice via a `FocusedNoticeContext`), `src/client/canvas/BoardController.tsx` (renders `BoardDecorator` when
  focused, publishes its notice), `src/client/settings/BoardSettings.tsx` (`initialSection?: SectionId`),
  `src/client/canvas/ViewPicker.tsx` (`only?: (v: View) => boolean`); e2e selectors that point at the moved buttons
  (see the list in the survey: `.toolbar` locators stay valid for the canvas items; board buttons are found under
  `[data-testid="board-decorator"]` or by role, which still works)

**Interfaces:**
- Consumes: `createBoard` (Task 2), `ContextMenuContext` (Task 4, the breadcrumb's canvas list), `useCanvasList`.
- Produces: test ids `canvas-toolbar` (class `toolbar` kept), `breadcrumb`, `breadcrumb-overview`, `breadcrumb-canvas`,
  `new-board` (button "+ Board", opens an inline form: input "Board name", button "Create board"; Enter creates and
  focuses the new board, Esc closes), `board-decorator` (attribute `data-board=<id>`), `board-views-button`.
  `BoardSettings` opens at `initialSection` (Task 6 uses `'access'`).

- [x] **Step 1: Failing tests**
  - `Breadcrumb shows Overview › canvas › board`, `the canvas segment lists the other canvases and navigates`, `the board segment fits the board` (callback called).
  - `NewBoardButton is hidden without createBoard`, `creates with the name only and calls onCreated(board)`, `shows the server's refusal`.
  - `BoardDecorator renders nothing at Far` (LodContext `far`), `renders the board items, hiding those the role or boardAllows refuses` (port the existing `BoardToolbar.*.test.tsx` cases to it).
  - `CanvasToolbar shows the focused board's notice in span.error`.
- [x] **Step 2: `bunx vitest run src/client` → the new tests FAIL.**
- [x] **Step 3: Implement** N7–N9. Position: `rf.flowToScreenPosition({ x: frame.x + frame.w, y: frame.y })`, minus the overlay host's client rect, `transform: translate(-100%, 0)`, height `FRAME_TITLE_H` scaled by the zoom with a minimum of 28 px. Don't render while the title bar is outside the pane.
- [x] **Step 4: Update e2e selectors and run the touched specs** (`bunx playwright test e2e/canvas-boards.spec.ts e2e/checkin.spec.ts e2e/relations.spec.ts e2e/access.spec.ts e2e/story-map.spec.ts e2e/columns.spec.ts e2e/filters.spec.ts e2e/views.spec.ts e2e/settings.spec.ts`) → PASS. Update `e2e/demo/canvas-boards.demo.ts` (no "Canvas" select).
- [x] **Step 5: `bunx playwright test --project=performance`** → every budget green on the first attempt.
- [x] **Step 6: Commit** `✨ feat(navigation): breadcrumb, + Board and board actions on the focused frame`

### Task 6: Menus for canvas, frame, area and lane

**Files:**
- Create: `src/client/canvas/menus.ts`, `src/client/canvas/menus.test.ts`
- Modify: `src/client/canvas/CanvasView.tsx` (`onPaneContextMenu`; `onNodeContextMenu` for `board` and `area` nodes),
  `src/client/canvas/BoardFrame.tsx` (in-place rename, N3), `src/client/canvas/LaneHeader.tsx` (`onContextMenu`),
  `src/client/canvas/newArea.ts` (`addNewArea` takes an optional centre)

**Interfaces:**
- Produces (pure, each returns `MenuItem[]` with the ids below):
  ```ts
  canvasMenu(a: { canCreateBoard: boolean; canManageCanvas: boolean; walking: boolean }, act: { newBoardHere; newAreaHere; fitCanvas; saveView }): MenuItem[]
  frameMenu(a: { canManageBoard: boolean; canWrite: boolean; arranges: boolean; allows: (t: Command['type']) => boolean; checkInIdle: boolean }, act: { rename; addLane; addColumn; settings; access; startCheckIn; fitBoard; unplace }): MenuItem[]
  areaMenu(a: { canManageCanvas: boolean }, act: { edit; fit; remove }): MenuItem[]
  laneMenu(a: { canWrite: boolean; allows: (t: Command['type']) => boolean; removable: boolean }, act: { rename; newCard; remove }): MenuItem[]
  ```
  Ids: `new-board-here`, `new-area-here`, `fit-canvas`, `save-view`, `rename-board`, `add-lane`, `add-column`,
  `board-settings`, `board-access`, `start-check-in`, `fit-board`, `unplace-board`, `edit-area`, `fit-area`,
  `remove-area`, `rename-lane`, `new-card-here`, `remove-lane`.

- [x] **Step 1: Failing tests** in `menus.test.ts`: per builder, `a viewer gets only the read entries` (canvas: `fit-canvas`; frame: `fit-board`; area: `fit-area`; lane: none); `an editor gets …`; `an admin gets everything`; `walking hides new-area-here and save-view`; `a story map board without lane.create hides add-lane` (via `allows`); `remove-lane is hidden when the lane is not removable`.
- [x] **Step 2: `bunx vitest run src/client/canvas/menus.test.ts` → FAIL.**
- [x] **Step 3: Implement the builders and wire them.** New board here: an inline name field at the pointer (the `NewBoardButton` form, anchored there), then `createBoard(id, title, canvasId, rf.screenToFlowPosition(point))`. New area here: `addNewArea` centred at the pointer. Fit area: the camera fits the area's rect with the Fit-board padding. Access…: `BoardSettings initialSection="access"`.
- [x] **Step 4: `bunx vitest run src/client` → PASS.**
- [x] **Step 5: Commit** `✨ feat(menus): right-click menus for the canvas, boards, areas and lanes`

### Task 7: Menus for card, clone and link

**Files:**
- Modify: `src/client/canvas/menus.ts` (+ tests), `src/client/canvas/useBoardHandlers.ts` (`onNodeContextMenu` uses
  `cardPointerAction`'s `'contextMenu'`), `src/client/canvas/CanvasView.tsx` (`onEdgeContextMenu` for relation and link
  edges), `src/client/canvas/CardEditor.tsx` / `CardModal.tsx` (`initialTab`), `src/client/canvas/linkAccess.ts`
  (`retypeVia`, beside `reverseVia`)

**Interfaces:**
- Consumes: Task 1's commands; `decideAccess`, `reverseVia`, `removeVia` (`linkAccess.ts`); `CardJumpContext`.
- Produces:
  ```ts
  cardMenu(a: { canWrite: boolean; statuses: { id: Id; name: string }[] }, act: { open; history; setStatus(id: Id); toggleDone; highlight; remove }): MenuItem[]
  cloneMenu(a: { canWriteHost: boolean; walking: boolean; lanes: { id: Id; title: string }[] }, act: { goToSource; moveTo(laneId: Id); remove }): MenuItem[]
  edgeMenu(a: { types: { id: Id; name: string }[]; currentType: Id; canChange: boolean; canReverse: boolean; canRemove: boolean; decide: boolean }, act: { retype(id: Id); reverse; remove; approve; reject }): MenuItem[]
  ```
  Ids: `open-card`, `card-history`, `set-status` (submenu `status-<id>`), `toggle-done`, `highlight-chain`,
  `delete-card`, `go-to-source`, `move-clone` (submenu `lane-<id>`), `remove-clone`, `change-type` (submenu
  `type-<id>`, the current type left out), `reverse`, `remove-link`, `approve-link`, `reject-link`.

- [x] **Step 1: Failing tests**: `a viewer's card menu is open-card, card-history, highlight-chain`; `set-status lists the board's statuses`; `the clone menu hides go-to-source while walking`; `change-type leaves out the current type`; `approve/reject only on a pending link the viewer may decide`; `CardEditor initialTab="history" opens on History`.
- [x] **Step 2: Run → FAIL.**
- [x] **Step 3: Implement and wire.** A card node that is a clone gets `cloneMenu`; its card's own entries come with Go to source. Retype a relation with `relation.retype`; retype a link with `link.retype` through `retypeVia` (the end the viewer may write; if both, `askedFrom`). A refusal shows in the focused board's notice (relation) or the canvas notice (link).
- [x] **Step 4: `bunx vitest run src/client` → PASS.**
- [x] **Step 5: Commit** `✨ feat(menus): right-click menus for cards, clones and link lines`

### Task 8: Navigation e2e, demo, docs, gate

**Files:**
- Create: `e2e/overview-menus.spec.ts` (access project; `e2e/navigation.spec.ts` already covers keyboard navigation and
  stays), `e2e/demo/navigation.demo.ts`
- Modify: `docs/superpowers/specs/2026-11-10-user-review-design.md` (an "As built in UR4" note under 2.1: rulings N1–N12
  and known limits), `CLAUDE.md` (a phase-4 paragraph after 3c; the 3c line "comes with phase 4" now done),
  `docs/superpowers/plans/2026-11-10-user-review-roadmap.md` (phase 4 boxes), `README.md` if it names `CanvasPicker` or
  the toolbar

- [x] **Step 1: E2E tests** (signed in as admin, Ann the member and Hannah the viewer, from `e2e/auth.ts`):
  - `the overview lists canvases and opens one`; `a member creates a canvas when the policy allows and becomes its admin`; `Users tab only for the admin`.
  - `breadcrumb back to the overview`; `+ Board makes a board the member administers`; `New board here places the frame at the pointer` (its frame's top-left within 1 px of the pointer's flow point).
  - `the decorator follows the focused board and is hidden at Far`.
  - `right-click on a card opens its menu; ⌃-click (button 0) still opens the status pop-up`; `Set status ▸ Done from the menu, ⌘Z undoes`.
  - `Change type on a link line, ⌘Z undoes`; `Move to unplaced row`; `rename a board in place on its frame`.
  - `the viewer's card menu has no write entries`.
  - `a deleted canvas link shows Canvas not found`.
- [x] **Step 2: `bunx playwright test e2e/overview-menus.spec.ts` → PASS.**
- [x] **Step 3: Demo** `e2e/demo/navigation.demo.ts` (overview → canvas → + Board → decorator → right-click menus on card and link → breadcrumb back), captions in `e2e/demo/captions.ts`; `bun run demo navigation` writes `demo-output/navigation.mp4`.
- [x] **Step 4: Docs** as listed.
- [x] **Step 5: Full gate**: `bun run lint && bun run typecheck && bun run test && bun run build && bun run e2e` → all green, perf first attempt.
- [x] **Step 6: Commit** `📝 docs(navigation): phase 4 as built, demo and roadmap`
