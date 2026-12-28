# Custom Card Types Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Developer-written card types (`type.json` + TypeScript), loaded by the server at runtime, with their own fields,
validation, derived values, faces, reactions and gestures; `risk` as the reference type.

**Architecture:** A code type is enabled on a board as an ordinary `CardTypeDef` with a `codeType` id, so the picker,
filters and MCP keep working. Type data lives on the card (`card.typeData[codeTypeId]`). The server compiles each type
folder with `Bun.build` into a `behavior` module (server + browser) and a `face` module (browser only), and passes a
registry into `applyCommand` **only for new writes**: replay, live entries in the browser and undo never get it, so
reactions and type validation never re-run.

**Tech Stack:** TypeScript, Bun (`Bun.build`, `bun test`), Hono routes in `src/server/app.ts`, React + React Flow, Vitest,
Playwright.

**Spec:** `docs/superpowers/specs/2026-11-02-custom-card-types-design.md` (ticket #8)

## Global Constraints

- The server is the only writer; every change is a command in the change log with an actor and an inverse.
- Type validators run only on new writes, never on load or replay. A board whose type data no longer validates still opens.
- Reactions patch only their own card or refuse; the patch is folded into the same change (one entry, one undo step, same actor).
- No type code at Far zoom: a type supplies at most a colour, drawn by `FarLayer`. p95 frame time < 50 ms at 1,000 cards; never raise the number.
- Gestures may not use ⌥-click, ⌃-click, N or ⌘Z, and never open a dialog.
- Risk: likelihood and impact are whole numbers 1–5, both optional; score = likelihood × impact; unscored shows "–" with no heat; bands Low 1–4 green, Medium 5–12 amber, High 15–25 red.
- Server option `--card-types <dir>`, env `SMARTCARDS_CARD_TYPES`; the flag wins.
- Everything in English; times 24-hour. Commits: Conventional Commits with emoji, no Co-Authored-By.

## Review Focus

1. A type folder with a syntax error or an invalid `type.json` next to a good one: the server starts, the good type loads, the bad one is logged and listed as unavailable (Task 3 test `skips a broken type and keeps the rest`).
2. Undo of a status change that a reaction patched: the card returns exactly to its previous status and type data, and the undo is not refused (Task 2 test `undo restores a reacted change exactly`; Task 5 test that the undo flag reaches the server).
3. An agent sending `typeData` for a type that isn't enabled on the board, or isn't loaded: refused with a clear message, nothing written (Task 2 test `refuses type data for an unavailable type`).
4. Switching a card's type and back: the first type's data is still there (Task 1 test `keeps another type's data when the type changes`).
5. Disabling a code type still used by cards: refused, same message style as today (Task 6 test `refuses disabling a code type in use`).

---

### Task 1: Data model for code types and type data

**Files:**
- Create: `src/shared/cardTypes/api.ts`
- Modify: `src/shared/types.ts` (`CardTypeDef`, `Card`, `CardInput`, `CardPatch`)
- Modify: `src/shared/commands.ts` (`PATCHABLE`, `card.create`, `card.update`)
- Modify: `src/shared/validate.ts` (`validateBoard`: structural check only)
- Test: `src/shared/commands.cardTypes.test.ts`, `src/shared/validate.test.ts`

**Interfaces:**
- Produces, in `src/shared/types.ts`:
  - `CardTypeDef { id; name; icon; codeType?: Id }`
  - `TypeData = { v: string; data: Record<string, JsonValue> }`
  - `Card.typeData?: Record<Id, TypeData>`, keyed by code type id. Optional: read it through `typeDataOf(card, codeType): TypeData | null`.
  - `CardInput.typeData?` and `CardPatch.typeData?: Record<Id, TypeData | null>`. `null` removes that key.
- Produces, in `src/shared/cardTypes/api.ts` (the author-facing API, exported as types only):
  - `TypeFieldDef { id; name; kind: 'integer' | 'number' | 'text' | 'choice'; min?; max?; options?: string[] }`
  - `CardTypeManifest { id; name; icon; version: string; fields: TypeFieldDef[] }`
  - `TypeEvent = { kind: 'status' | 'lane' | 'zone'; from: Id | null; to: Id | null }`
  - `ReactionPatch = { data?: Record<string, JsonValue>; statusId?: Id; fields?: Card['fields'] }`
  - `ReactionResult = void | { patch: ReactionPatch } | { refuse: string }`
  - `TypeContext { card: Readonly<Card>; data: Readonly<Record<string, JsonValue>>; board: Readonly<Board> }`
  - `CardTypeBehavior { validate?(ctx): string[]; derive?(ctx): Record<string, string | number | null>; react?(event, ctx): ReactionResult; farColor?(ctx): string | null; gestures?: { key: string; label: string; apply(ctx): Record<string, JsonValue> }[] }`
  - `FaceProps { card; data; derived; board; zoom: 'mid' | 'close' }`
  - `CardTypeFace { Front?: ComponentType<FaceProps>; Back?: ComponentType<FaceProps> }`

- [x] **Step 1: Write failing tests** in `src/shared/commands.cardTypes.test.ts`:
  - `stores type data on create and update`: after `card.update` with `typeData: { risk: { v: '1', data: { likelihood: 3 } } }`, `card.typeData.risk.data.likelihood === 3`, and the inverse restores `typeData: { risk: null }`.
  - `merges per type id`: an update to `typeData.risk` leaves `typeData.other` untouched, and the inverse only names `risk`.
  - `keeps another type's data when the type changes`: change `typeId` from the risk `CardTypeDef` to a plain type and back; `typeData.risk` is unchanged.
  - In `validate.test.ts`, `rejects malformed type data`: `typeData.risk = { data: 1 }` gives an error naming the card. A board without `typeData` validates.
- [x] **Step 2: Run them and see them fail.** Run: `bunx vitest run src/shared/commands.cardTypes.test.ts src/shared/validate.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.** Add `'typeData'` to `PATCHABLE`. Merge `typeData` per key in `card.update`, the same way `fields` already merges, and pass the old values per key into the inverse. Run `checkPatchKeys` with `UNSAFE_KEYS` on the `typeData` keys. `validateBoard` checks only the shape: object of `{v: string, data: object}`, and `codeType` is a string when present.
- [x] **Step 4: Run the tests and see them pass, then run `bun run typecheck`.** Expected: PASS, no type errors.
- [x] **Step 5: Commit** `✨ feat(shared): type data on cards and code types on boards`

### Task 2: Type validation and reactions on new writes

**Files:**
- Create: `src/shared/cardTypes/runtime.ts`
- Create: `src/shared/cardTypes/fixture.ts` (test-only fixture type, never loaded by the server)
- Modify: `src/shared/commands.ts` (`ApplyContext`, `applyCommand`)
- Test: `src/shared/cardTypes/runtime.test.ts`

**Interfaces:**
- Consumes: Task 1 types.
- Produces:
  - `CardTypeRegistry { get(codeType: Id): { manifest: CardTypeManifest; behavior: CardTypeBehavior } | undefined }`
  - `ApplyContext.cardTypes?: CardTypeRegistry`. Present only for new writes: `BoardStore.apply` without the undo flag.
  - `checkTypeFields(manifest, data): string[]`: the built-in checks. Integer and range, number range, choice membership, unknown keys.
  - `runReactions(before: Board, after: Board, cmd: Command, registry): Command[]`: patch commands (`card.update` for data and fields, `card.setStatus` for status). Throws `CommandError('invalid', message)` on a refusal.

- [x] **Step 1: Write failing tests** in `runtime.test.ts`. The fixture type `fixture` has a `count` integer 0–9 field. It reacts to a lane move by setting `data.moves += 1`, refuses `status` to the done status while `count === 0` with "count first", and its gesture `+` increments `count`. Tests:
  - `validates fields on write`: `count: 12` is refused with a message naming "count"; `count: 2.5` is refused.
  - `folds a reaction into the same change`: with the registry, `card.move` to another lane gives `resolved.type === 'batch'`, a single `ApplyResult`, and `typeData.fixture.data.moves === 1`.
  - `undo restores a reacted change exactly`: apply the result's `inverse` **without** a registry; the card equals its state before the move.
  - `refuses with the type's message`: toggleDone with `count === 0` throws `CommandError` "count first", and the board is unchanged.
  - `sees zone moves with from and to`: a zone move delivers `{kind: 'zone', from, to}`.
  - `reads the board`: the reaction can count other cards in the lane; assert the value it writes.
  - `refuses type data for an unavailable type`: `typeData.ghost` while `ghost` isn't in the registry, or no `CardTypeDef` on the board has `codeType: 'ghost'`, is refused with "card type ghost is unavailable".
  - `skips reactions and type validation without a registry`: replay-style apply of invalid stored data succeeds.
  - `an unrelated change ignores stale type data`: a card with `count: 12` already stored can still change status.
  - `an unavailable type doesn't block moves`: a card whose type isn't in the registry moves without reactions.
- [x] **Step 2: Run them and see them fail.** Run: `bunx vitest run src/shared/cardTypes/runtime.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.** In `applyCommand`, after `apply()` and only when `ctx.cardTypes` is set:
  - Validate type data only where this write sets it: a `typeData` patch or a reaction patch. Use the built-in checks plus `behavior.validate`. A status change on a card whose stored data no longer validates still goes through.
  - Skip reactions for a card whose code type is unavailable: the change goes through without them.
  - Call `runReactions` with the card's status, lane and zone before and after.
  - When there are patch commands, apply them to `next`, rewrite `resolved` to `{type: 'batch', commands: [resolved, ...patches]}` (append to its `commands` if it already is a batch), and rewrite `inverse` as a batch of the patches' inverses in reverse, followed by the original inverse.
  - Reactions see read-only clones. A reaction that throws counts as a refusal with "card type <id> failed: <message>".
- [x] **Step 4: Run the tests and see them pass.** Then run `bun run test` to confirm nothing else changed. Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(shared): card type validation and reactions on new writes`

### Task 3: Server loads, compiles and serves types

**Files:**
- Create: `src/server/cardTypes/load.ts`
- Modify: `src/server/config.ts` (`FLAGS`, `ServerConfig.cardTypes?: string`, `parseConfig`, `startupLine`)
- Modify: `src/server/main.ts` (load before listening; log each failure)
- Modify: `src/server/store.ts` (`apply(boardId, cmd, actor, opts)`; `opts.undo` skips the registry)
- Modify: `src/server/app.ts` (POST `/api/boards/:id/commands` accepts `undo: true`; new GET routes)
- Test: `src/server/cardTypes/load.buntest.ts` (added to the `test` script in `package.json`), `src/server/config.test.ts`, `src/server/app.test.ts`

**Interfaces:**
- Consumes: `CardTypeRegistry` (Task 2).
- Produces:
  - `loadCardTypes(dir: string): Promise<LoadedTypes>`
  - `LoadedTypes extends CardTypeRegistry { list(): { manifest; hasFace: boolean }[]; unavailable: { id: string; reason: string }[]; module(id, part: 'behavior' | 'face'): string | undefined }`. `module` returns compiled ESM source.
  - A type folder is `<dir>/<id>/type.json` + `behavior.ts` (required) + `face.tsx` (optional). The folder name must equal `manifest.id`.
  - `GET /api/card-types` → `{ types: {manifest, hasFace}[], unavailable }`.
  - `GET /api/card-types/:id/:part.js` → `text/javascript`, with the same Host and Origin rules and the same session rule under login as other `/api` routes. Returns 404 for an unknown id.
  - `react` and `react/jsx-runtime` stay external in the face build. The client provides them through an import map (Task 5).

- [x] **Step 1: Write failing tests.**
  - `config.test.ts`, `reads --card-types and SMARTCARDS_CARD_TYPES; the flag wins`.
  - `load.buntest.ts`, each run against a temporary directory:
    - `loads a type and validates through it`.
    - `skips a broken type and keeps the rest`: one folder has a syntax error, one has `type.json` without `version`, one is good. Expect one loaded type and two `unavailable` entries with reasons.
    - `refuses reserved gesture keys`: a gesture on `n` makes that type unavailable with "gesture key n is reserved".
    - `refuses a folder whose name differs from its id`.
  - `app.test.ts`:
    - `serves the type list and modules`.
    - `404 for an unknown type module`.
    - `an undo-flagged command skips reactions`: use the fixture type, registered through a test registry.
- [x] **Step 2: Run them and see them fail.** Run: `bun test src/server/cardTypes/load.buntest.ts && bunx vitest run src/server/config.test.ts src/server/app.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.** In `load.ts`, build with `Bun.build({ entrypoints, format: 'esm', target: 'browser', external: ['react', 'react/jsx-runtime'] })`. Keep the outputs in memory, and import `behavior` on the server through a `data:` URL or a file in a temporary directory. Reserved gesture keys are `n`, `z` and any key with a modifier. Without `--card-types` the registry is empty. In `main.ts`, print one line per loaded type and one per unavailable type with its reason.
- [x] **Step 4: Run the tests and see them pass.** Run `bun run test`. Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(server): load, compile and serve card types at runtime`

### Task 4: The risk reference type

**Files:**
- Create: `card-types/risk/type.json`, `card-types/risk/behavior.ts`, `card-types/risk/face.tsx`
- Test: `card-types/risk/behavior.test.ts` (included in Vitest via `vitest.config.ts`)

**Interfaces:**
- Consumes: `CardTypeManifest`, `CardTypeBehavior`, `CardTypeFace` (Task 1). The type imports them from `src/shared/cardTypes/api.ts` as types only.
- Produces:
  - `type.json`: `{id: 'risk', name: 'Risk', icon: '⚠️', version: '1', fields: [{id: 'likelihood', name: 'Likelihood', kind: 'integer', min: 1, max: 5}, {id: 'impact', name: 'Impact', kind: 'integer', min: 1, max: 5}]}`.
  - `derive` returns `{score: number | null, band: 'Low' | 'Medium' | 'High' | null}`.
  - `farColor` returns the band colour or `null`.
  - `Front` shows the score in a large font (or "–") with the heat accent. `Back` shows the score and band name.

- [x] **Step 1: Write failing tests** in `behavior.test.ts`:
  - `scores likelihood × impact`: 3 × 4 → 12, Medium.
  - `bands meet at their edges`: 4 → Low, 5 → Medium, 12 → Medium, 15 → High, 25 → High.
  - `unscored has no score and no heat`: only likelihood set → `{score: null, band: null}` and `farColor` is `null`.
  - `heat colours`: Low, Medium and High map to the three colours. Use CSS variables `--risk-low`, `--risk-medium` and `--risk-high` with hex fallbacks, chosen to stay distinct from the status colours in `DEFAULT_STATUSES`.
- [x] **Step 2: Run them and see them fail.** Run: `bunx vitest run card-types/risk`. Expected: FAIL.
- [x] **Step 3: Implement** `behavior.ts` and `face.tsx`. The face uses only class names defined in the face file's own `<style>`, scoped under `.ct-risk`, so it needs no app CSS. Status colour and badge stay owned by `CardNode`; the face renders inside the card body.
- [x] **Step 4: Run the tests and see them pass. Then confirm `loadCardTypes('card-types')` loads `risk`** by adding `loads the shipped risk type` to `load.buntest.ts`. Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(card-types): risk reference type`

### Task 5: Client loads types and renders them

**Files:**
- Create: `src/client/cardTypes/useCardTypes.ts`, `src/client/cardTypes/TypeFace.tsx`
- Modify: `index.html` (import map: `react`, `react/jsx-runtime` → the app's copies, exposed through `src/client/cardTypes/shim.ts`)
- Modify: `src/client/canvas/CardNode.tsx` (front face at mid/close; "type unavailable" badge)
- Modify: `src/client/canvas/CardBack.tsx` (back face and type fields)
- Modify: `src/client/canvas/CardEditor.tsx` (inputs per `TypeFieldDef`, sent as `card.update` `typeData`; the server's refusal text is shown inline like other field errors)
- Modify: `src/client/canvas/FarLayer.tsx` (marker from a precomputed `Map<cardId, color>`)
- Modify: `src/client/api.ts` (`sendCommand(boardId, command, actor, opts?: { undo?: boolean })`), `src/client/interaction/undo.ts` (undo and redo send `undo: true`)
- Test: `src/client/cardTypes/useCardTypes.test.ts`, `src/client/canvas/CardNode.test.tsx`, `src/client/canvas/CardEditor.test.tsx`, `src/client/interaction/undo.test.ts`

**Interfaces:**
- Consumes: Task 3 routes; Task 1 API types.
- Produces: `useCardTypes(): { get(codeType): LoadedClientType | undefined; unavailable: Set<Id>; ready: boolean }`, where `LoadedClientType = { manifest; behavior; face?: CardTypeFace }`, loaded once per page with dynamic `import()`. The far colour map is `useMemo` over `board.cards` and the registry, so no type code runs inside the draw loop.

- [x] **Step 1: Write failing tests.**
  - `CardNode.test.tsx`, `renders the type's front face at mid and close, not at far`.
  - `CardNode.test.tsx`, `shows "type unavailable" for a code type that isn't loaded and keeps the title`.
  - `CardEditor.test.tsx`, `edits type fields and sends typeData`: assert the command payload `{typeData: {risk: {v: '1', data: {likelihood: 3}}}}`.
  - `CardEditor.test.tsx`, `type fields are read-only when the type is unavailable`.
  - `undo.test.ts`, `undo and redo send the undo flag`.
  - `useCardTypes.test.ts`, `loads listed types once and reports unavailable ones`.
- [x] **Step 2: Run them and see them fail.** Run: `bunx vitest run src/client`. Expected: FAIL.
- [x] **Step 3: Implement.** Errors thrown while rendering a face are caught by an error boundary in `TypeFace.tsx`, which falls back to the generic card body.
- [x] **Step 4: Run the tests and see them pass. Then run `bun run typecheck` and `bun run lint`.** Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(client): render card types, their fields and far colour`

### Task 6: Enable types per board, and gestures

**Files:**
- Modify: `src/client/settings/BoardSettings.tsx` (Types tab: an "Add code type" list from `useCardTypes()` adds a `CardTypeDef` with `codeType`; code types show as such and can't have their icon edited)
- Modify: `src/shared/commands.ts` (`checkConfigReferences`: the existing in-use refusal also covers code types; changing `codeType` on an existing def is refused)
- Modify: `src/client/interaction/useShortcuts.ts` (a gesture key on the hovered card of that type sends `card.update` with `typeData` from `gesture.apply`)
- Modify: `src/server/mcp.ts` (the board output lists type fields per code type; `update_card` accepts `typeData`)
- Test: `src/client/settings/BoardSettings.test.tsx`, `src/shared/commands.test.ts`, `src/client/interaction/useShortcuts.test.tsx`, `src/server/mcp.test.ts`

- [x] **Step 1: Write failing tests.**
  - `BoardSettings.test.tsx`, `enables a code type`: the `config.update` payload holds `{codeType: 'risk', name: 'Risk', icon: '⚠️'}`.
  - `commands.test.ts`, `refuses disabling a code type in use`.
  - `useShortcuts.test.tsx`, `a type gesture on the hovered card sends its patch`.
  - `useShortcuts.test.tsx`, `N still creates a card over a typed card`.
  - `mcp.test.ts`, `update_card sets type data and the server validates it`: an out-of-range value returns the type's message.
- [x] **Step 2: Run them and see them fail.** Run: `bunx vitest run src/client/settings src/shared/commands.test.ts src/client/interaction src/server/mcp.test.ts`. Expected: FAIL.
- [x] **Step 3: Implement.**
- [x] **Step 4: Run the tests and see them pass.** Run `bun run test`. Expected: PASS.
- [x] **Step 5: Commit** `✨ feat: enable card types per board, gestures and agent access`

### Task 7: End to end, performance and docs

**Files:**
- Modify: `playwright.config.ts` (start the API with `--card-types ./card-types`)
- Modify: `scripts/seed-demo.ts` (the `perf` and `crowd` boards enable `risk`; every fifth card is a scored risk card)
- Create: `e2e/card-types.spec.ts`
- Modify: `README.md`, `CLAUDE.md` (the `--card-types` option and the type folder layout), and `docs/superpowers/specs/2026-11-02-custom-card-types-design.md` for any call the build changed

- [x] **Step 1: Write the e2e spec.**
  - `enable risk, create, score and see the number and heat`: score 3 × 4 shows "12" with the Medium accent at Close, and the marker shows at Far.
  - `an invalid score is refused inline`: 7 is refused with a message.
  - `undo restores the old score`.
  - `a removed type degrades and keeps data`: restart the API with no `--card-types`. Expect a "type unavailable" badge with the title still shown, then restart with it and see the score is back.
- [x] **Step 2: Run them and see them fail.** Run: `bunx playwright test e2e/card-types.spec.ts`. Expected: FAIL until wired.
- [x] **Step 3: Wire the seed and the config.**
- [x] **Step 4: Run the full gate.** Run: `bun run test && bun run typecheck && bun run lint && bun run e2e`. Expected: PASS, with `e2e/performance.spec.ts` and `e2e/performance-crowd.spec.ts` inside budget with risk cards on the board.
- [x] **Step 5: Commit** `✅ test(e2e): card types end to end and under the performance budget`
