# Custom card types

Extends `2026-10-28-smartcards-design.md`, which stays the source of truth for board behaviour. Storage and access
stay as described in `2026-10-31-stage-2-backends-and-access-design.md`; live sync as in
`2026-11-01-stage-3-collaboration-design.md`.

Ticket: #8. Marked **(call)** = decided by the designer, not by the owner. Check these while reading.

## 1. Intent

Today a card type is a name and an icon (`CardTypeDef {id, name, icon}`), and every card shows the same board-wide
fields. Some cards need to carry structured data that the board understands and shows. The first is a **risk**: in a
check-in, the facilitator and the room should read a risk's weight at a glance (likelihood × impact, in a large font on
the front of the card) instead of opening it.

A **code type** packages everything that makes a kind of card special: its own typed fields with validators, values
computed from them, its own look, how it reacts when it changes or moves, and gestures on the card. Developers write code
types; board admins choose which ones a board uses.

## 2. Goals, non-goals, anti-goals

**Goals**
- A developer can write a card type as a folder: `type.json` for structure, TypeScript for behaviour.
- The server loads types at runtime from a directory. Adding a type needs no rebuild of the app.
- A type can: declare its own fields and validate them; compute derived values; render its own front and back face at
  Mid and Close zoom; react to status changes and to moves between lanes and zones; read the rest of the board; handle
  its own gestures on its card.
- The `risk` type ships as the reference type: fields, validation, derived score and its own look, end to end.
  Reactions, refusals, gestures and board reads are proven by a **test-only fixture type** that never ships.

**Non-goals**
- Sandboxing type code. Types are trusted like the server's own code.
- Uploading or installing types through the UI.
- Types as npm packages.
- Types changing **other** cards, or issuing commands of their own.
- Types adding UI outside their own card: lane decorations, toolbar actions, overlays.
- Custom drawing at Far zoom.

**Anti-goals** (failure even if it works)
- A type that breaks the 1,000-card budget, or runs code in the Far frame loop.
- A type change that skips the change log, the actor or undo. The server stays the only writer.
- Losing a card's type data because a type failed to load.
- Type colour replacing status colour. Status stays colour + badge, never columns; a type adds to that, it does not
  take it over.
- A type gesture that collides with the meeting gestures (⌥-click, ⌃-click, N, ⌘Z) or needs a dialog for them.

## 3. Constraints

- Commands are applied by the same shared code on client and server (`src/shared/commands.ts`), so a type's behaviour
  must run on both sides and be deterministic for a given board and command.
- The whole board is one JSON state replayed from the change log (`src/server/storage/schema.ts`), on every backend
  (file, sqlite, postgres, supabase). No new tables.
- Every command returns `{resolved, inverse, cardIds}`; compound effects are one `batch` (one log entry, one undo step).
- Far zoom is canvas-only (`src/client/canvas/FarLayer.tsx`). p95 frame time < 50 ms at 1,000 cards
  (`e2e/performance.spec.ts`, and with the crowd in `e2e/performance-crowd.spec.ts`).
- Everything in English; times 24-hour.

## 4. What the owner decided

### 4.1 Authoring and loading
- A type is a folder: `type.json` (id, name, icon, version, fields with validators) plus a TypeScript entry for
  behaviour and faces.
- The operator points the server at a directory of types: `--card-types <dir>`, or `SMARTCARDS_CARD_TYPES`
  (the flag wins, like the other options in `src/server/config.ts`) **(call: names)**.
- Types are trusted, installed by whoever runs the server. No sandbox, no UI upload.
- At startup the server compiles each type with Bun into an ES module served at `/api/card-types/<id>.js`, under the
  same Host and Origin rules as REST (and the session rule under login). The client loads it with dynamic `import()`.
- The server itself imports the same compiled module, so validation and reactions run on the server too.

### 4.2 Capabilities
- **Own fields + validation.** Fields declared in `type.json`, on top of the board-wide `board.fields`. Validators run
  in `src/shared/validate.ts` and on every write: card editor, REST, MCP.
- **Derived values.** Pure functions of the card (and the board, read-only), shown by the face, e.g. the risk score.
- **Custom look.** Custom React for the front and back face at Mid and Close. At Far, a type may only supply a colour or
  marker, which the existing FarLayer draws. No type code runs in the Far frame loop.
- **Reactions.** A type sees a status change, a move to another lane, and a move into another zone, each with from and to.
  A zone is what the UI calls a column (`2026-11-02-board-columns-design.md`). A card that moves along with its column
  (`zone.move`) keeps its zone, so that is not a zone change **(call)**.
  A reaction may patch **its own card only** (its type data, status, fields) or **refuse** the change with a message.
  A patch is folded into the same command: one change-log entry, one undo step, the same actor.
- **Read the board.** Other cards, lanes, value cards and relations, read-only.
- **Gestures.** A type may handle its own keyboard and pointer interactions on its own card. They may not take over
  ⌥-click, ⌃-click, N or ⌘Z.

### 4.3 Storage
- Type data lives on the card in board state (e.g. `card.typeData`), and goes through the normal commands
  (`card.create`, `card.update`), change log, undo, live sync and all backends.
- Agents set type data through `card.update` over REST and MCP; the server validates it against the type.

### 4.4 Relation to today's types
- Code types **coexist** with the simple settings types (name + icon, the Types tab in
  `src/client/settings/BoardSettings.tsx`, `DEFAULT_TYPES` in `src/shared/defaults.ts`).
- An admin enables a code type per board. It then appears in the same type picker as the simple types
  (`src/client/canvas/CardEditor.tsx`), in filters (`src/shared/filters.ts`) and for agents by name (`src/server/mcp.ts`).

### 4.5 A missing type
- When a type a board uses is not available (removed or failed to load), the server still starts and logs the reason.
- Those cards render as generic cards with a "type unavailable" badge. Their type data is kept untouched and is
  read-only until the type is back.
- Only the type data is read-only **(call)**. Status changes and moves still work, so a meeting is never blocked by a
  missing type; they run without the type's reactions, and nothing is replayed when the type comes back.

### 4.6 Versions
- Type validators run **only on new writes**, never when a board loads or replays. A stricter or changed type can
  never stop a board from opening.
- Stored type data is kept as is and tagged with the type version that wrote it. The type copes with older shapes.
- No migrations and no per-board version pinning in this ticket.

### 4.7 Undo, replay and type changes **(call)**
- The change log stores the command with the reaction's patch already folded in. Undo applies that stored inverse
  exactly; replay applies stored commands. Neither runs reactions again, so undo can't be refused and nothing applies
  twice.
- Changing a card's type keeps the old type's data on the card, hidden, and it comes back if the card switches back.
- Disabling a code type on a board is refused while cards still use it, the same as removing a type or zone in use
  today (`checkConfigReferences` in `src/shared/commands.ts`).

## 5. The reference type: risk

- **Fields:** likelihood and impact.
  - Whole numbers from 1 to 5 **(call)**.
  - Both optional, so a risk card can exist before anyone scores it **(call)**.
- **Score:** likelihood × impact, so 1–25. Unscored (either field empty) shows "–" and no heat colour.
- **Heat bands** **(call)**: Low 1–4 green, Medium 5–12 amber, High 15–25 red. 13 and 14 can't occur, so the bands meet.
- **Front (Mid, Close):** title as usual plus the score in a large font as the most prominent element, and the heat
  colour as an accent. The status colour and badge stay as they are.
- **Far:** the heat colour as a marker, drawn by FarLayer.
- **Back and editor:** likelihood and impact next to the board's normal fields, as number inputs that enforce the range.
  The back repeats the score with its band name ("High") **(call)**.
- **Validation:** out-of-range or non-integer values are refused with a clear message, the same from the editor,
  REST and MCP.

## 6. Left to the builder

- The exact shape of `type.json` and of the TypeScript API (the face components, the reaction signature, the read-only
  board view). Keep it small and typed; publish its types so a type author gets autocompletion.
- How a type is enabled per board in the settings screen, and the config command that records it.
- How compiled modules are cached and versioned between server restarts and in the browser.
- Whether the `risk` type lives in the repo as an example folder that tests and the perf board load.

## 7. How we know it works

- Unit tests: risk validators, score and bands; validation through `validate.ts`; with the fixture type, a reaction
  folded into its command with one inverse, a refusal, a lane and a zone move with from/to, a board read and a gesture;
  undo of a reacted change restoring the old card exactly; a missing type keeping its data read-only; a board with
  type data that no longer validates still opening.
- Server tests: types load from the directory, the module is served under the REST rules, a broken type is logged and
  skipped while the server starts.
- E2E: enable `risk` on a board, create a risk card, score it, see the number and the heat; an invalid value is refused;
  undo restores the old values.
- Performance: the perf board includes risk cards, and the existing budgets still hold.

## 8. As built (calls the build settled)

- **Type data merges per field.** `card.update` merges `typeData` per type id and per data key; a `null` value deletes a key. The
  inverse names only the keys the write set, so two field edits made at the same time both stay and an undo reverts only
  its own field. (A first draft replaced a type's whole data object and lost the first score when two fields were saved in
  quick succession.) A reaction's patch is merged the same way.
- **The undo flag skips reactions only.** The client marks undo and redo with `undo: true` so the server applies the stored
  inverse without running reactions again. Type validation still runs on every write, flagged or not, so the flag cannot be
  used to get around a type's checks. Consequence: an undo that would restore data a type no longer accepts (a validator
  tightened since) is refused with the type's message instead of writing it.
- **Faces share the app's React without an import map.** The server rewrites `import … from "react"` and
  `"react/jsx-runtime"` in a compiled face into reads from `globalThis.__SAB_REACT__`, which the client fills in at
  startup (`src/client/cardTypes/shim.ts`). Faces therefore use the app's one React (hooks and context work).
- **Enabling `risk`.** The default board types already hold a simple type with id `risk`. "Add code type" turns it into the
  code type in place (same id), so existing risk cards keep working. A code type's `codeType` can be set on a simple type
  but never changed or removed afterwards, and a code type that cards use cannot be removed (the existing in-use refusal).
- **Reserved gesture keys** are `n`, `f`, `z` and Space (the meeting keys), `0` (Fit board) and `v` (views, PR 6), and a key must be a single character without modifiers.
  A gesture acts on the card under the pointer.
- **Far marker.** A type's `farColor` becomes a coloured disc at the bottom right of the card's tile; the colours are computed
  in a `useMemo` over the board, never in the draw loop.
- **Board reads in faces** go through a ref to the newest board (`BoardRefContext`), so a change to the board does not render
  every card again; a face re-derives when its own card changes.
