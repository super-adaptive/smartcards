# Board templates and the Act & Respond routine Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Organisation-wide board templates on top of board types, with Act & Respond built in, then the generic board
features that routine needs (required fields, due date, configurable walk, outcome strip, owners from accounts).

**Architecture:** A template is an organisation record (`BoardTemplate`: name, board type, version, `TemplateSetup`)
stored in accounts storage beside tracker connections and logged in the organisation log; built-ins live in code. A
board is created from a template by overlaying its setup on `createBoard` before the type's `init`, and remembers its
source in `Board.template`. The later features are board settings (optional keys read through `xOf()` helpers) that a
template simply presets.

**Tech Stack:** TypeScript, Bun, Hono, React, `@xyflow/react`, Vitest, `bun test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-16-board-templates-design.md`.

## Global Constraints

- No new board type. Templates are `main`-only in v1 (`boardType: 'main'`).
- Copy on create: nothing a template change does may alter an existing board.
- Absent settings mean today's behaviour; existing boards must not change.
- Template writes: organisation admin only (403 `ROLE_DENIED` otherwise); built-ins answer 409 to every write.
- Template events in the organisation log: `template.set { templateId, name, version }`, `template.remove { templateId,
  name }`, written in one backend call with the record.
- Built-in ids start with `builtin-`; organisation template ids are `tpl-` plus a generated id and never start with
  `builtin-`.
- Template names: 1–80 characters after trimming, unique per organisation case-insensitively, built-ins included.
  Description ≤ 2,000 characters.
- Not in a template: cards, relations, value cards, people, agents, access, views, tracker connections, clones,
  check-in state, widgets with a `valueCardId`.
- English UI text; 24-hour times. Conventional Commits with emoji, no Co-Authored-By.
- Meeting interactions never need a dialog (applies from PR 4 on).

## Review Focus

- A template whose stored setup no longer validates (code changed since it was saved) → create answers 400
  `template "<name>" is invalid: …` and no board exists afterwards. Test in Task 3.
- A template removed between loading the picker and pressing Create → 404 `template "<id>" not found`, the form shows
  the error and keeps its input. Tests in Tasks 3 and 5.
- Saving from a board with uploaded column logos (≤ 48 KB each) → a setup above 256 KB of JSON is refused with 400
  `a template is at most 256 KB; this board's setup is <n> KB`. Test in Task 3.
- A name differing only in case or surrounding spaces from an existing one, built-ins included → 409
  `a template named "<name>" already exists`. Test in Task 1 (`templateErrors`) and Task 3 (route).
- An MCP token of a member who is not organisation admin calling `save_template` / `remove_template` → refused like
  REST (403). Test in Task 4.

---

## Roadmap (keep the checkboxes current)

- [x] **PR 1 · Templates** (Tasks 1–6 below). Act & Respond v1: lanes, statuses, types, fields, description.
- [ ] **PR 2 · Required fields, Incomplete mark, owners from the organisation's accounts** (spec 5.2, 5.6). Act &
  Respond v2 adds `requiredFields`. Own plan section when started. Runs `performance` and `card-faces`.
- [ ] **PR 3 · Due date and Overdue** (spec 5.3). v3 adds `dueFieldId`. Runs `performance` and `card-faces`.
- [ ] **PR 4 · The check-in walk** (spec 5.4). v4 adds `walk`. Runs `performance`.
- [ ] **PR 5 · The outcome strip** (spec 5.5), then `bun run demo act-and-respond`. v5 adds `outcomes`. Runs
  `performance` and `card-faces`.

Each PR lands through the project's ship-it skill; the next PR's tasks are written into this file when it starts.

**Spec correction found while planning:** board creation writes no log entry (`BoardStore.create` starts `changes: []`),
so "the board's first log entry records the template" does not exist to hang it on. Provenance is `Board.template` only,
shown in Board settings as `Created from template "<name>" (v<version>)`. Task 6 updates the spec.

---

## PR 1 · Templates

### Task 1: Template model and the Act & Respond built-in

**Files:**
- Create: `src/shared/templates/model.ts`, `src/shared/templates/actAndRespond.ts`, `src/shared/templates/builtIn.ts`
- Modify: `src/shared/types.ts` (`Board.template?`), `src/shared/validate.ts` (check `template` shape)
- Test: `src/shared/templates/model.test.ts`, `src/shared/templates/builtIn.test.ts`

**Interfaces:**
- Produces (`model.ts`):
  - `interface BoardTemplate { id: Id; name: string; description: string; boardType: 'main'; version: number; setup:
    TemplateSetup; builtIn?: true; updatedAt?: string; updatedBy?: Actor }`
  - `type TemplateSetup = Pick<Board, 'description' | 'statuses' | 'doneStatusId' | 'types' | 'fields' |
    'relationTypes' | 'zones'> & { lanes: { id: Id; title: string; height: number }[]; widgets?: Widget[];
    incomingLinks?: Board['incomingLinks'] }` (PRs 2–5 add their setting keys here).
  - `type TemplateRef = { id: Id; version: number; name: string }`; `Board.template?: TemplateRef`.
  - `setupFromBoard(board: Board): TemplateSetup` — copies the keys; lanes without `valueCards`; widgets without
    `valueCardId`; deep copies.
  - `applyTemplate(board: Board, t: BoardTemplate): Board` — overlays `t.setup` (lanes get `valueCards: []`), sets
    `board.template = { id, version, name }`, `board.description = setup.description`. Pure.
  - `templateErrors(t: BoardTemplate, others: BoardTemplate[]): string[]` — name rules, description length, id rules
    (`builtin-` reserved for built-ins), `boardType === 'main'`, setup size ≤ 256 KB (`JSON.stringify(setup).length`),
    and the setup builds a valid board: `validateBoard(applyTemplate(createBoard('template-check', 'x'), t))` is empty.
  - `parseBoardTemplate(value: unknown, what?: string): BoardTemplate` — throws `Error` naming `what` on a bad shape
    (the storage parser; mirrors `parseTrackerConnection`).
  - `templateOutline(t: BoardTemplate): { lanes: string[]; types: string[] }`.
  - `TEMPLATE_MAX_BYTES = 256 * 1024`, `BUILT_IN_PREFIX = 'builtin-'`.
- Produces (`builtIn.ts`): `BUILT_IN_TEMPLATES: readonly BoardTemplate[]` (each `builtIn: true`), `builtInTemplate(id):
  BoardTemplate | undefined`.

- [x] **Step 1: Write the failing tests.** `model.test.ts`:
  - `setupFromBoard` drops cards, relations, people, agents, access, views, lanes' `valueCards`, and a widget with
    `valueCardId`; keeps a `statusCounts` widget without one.
  - `applyTemplate(createBoard('b1','B'), t)` has `t.setup.lanes` titles in order, each with `valueCards: []`,
    `template` equal to `{ id: t.id, version: t.version, name: t.name }`, and `validateBoard(...)` empty.
  - round trip: `setupFromBoard(applyTemplate(createBoard('b','B'), t))` deep-equals `t.setup`.
  - `templateErrors`: `'  '` name → error; 81-char name → error; `'act & respond'` vs built-in `'Act & Respond'` → error
    containing `already exists`; org id `builtin-x` → error; a setup whose status list is empty → error from
    `validateBoard`; a setup of 300 KB (a zone `image` padded) → error containing `256 KB`.
  - `parseBoardTemplate({})` throws; `parseBoardTemplate(JSON.parse(JSON.stringify(t)))` deep-equals `t`.
  - `validateBoard` refuses `template: { id: 1 }` and accepts a well-formed one.

  `builtIn.test.ts`: every built-in has `templateErrors(t, BUILT_IN_TEMPLATES.filter(o => o !== t))` empty, an id
  starting `builtin-`, and `builtIn: true`; `builtInTemplate('builtin-act-and-respond')` has lanes `['Inbox', 'Actions',
  'Decisions', 'Context', 'Retro']`.
- [x] **Step 2: Run** `bunx vitest run src/shared/templates` — Expected: FAIL (modules missing).
- [x] **Step 3: Implement** `model.ts`, `builtIn.ts`, `actAndRespond.ts`, the `Board.template` type and its
  `validateBoard` check. `config.update` already refuses `template` (not in `CONFIG_PATCHABLE`); add one assertion for
  it in `model.test.ts`.

  Act & Respond v1 (`builtin-act-and-respond`, version 1, `boardType: 'main'`), exact content:
  - name `Act & Respond`; description (template) `Obeya's Act & Respond routine for a management team: act on new
    problems and requests, follow up on actions, share context.`
  - lanes (height `DEFAULT_LANE_H`): `inbox` Inbox, `actions` Actions, `decisions` Decisions, `context` Context,
    `retro` Retro.
  - statuses: `new` New `#8a94a6` `○` key `1` open; `ongoing` Ongoing `#e0a100` `⧗` key `2` open; `blocked` Blocked
    `#d64545` `✕` key `3` attention; `done` Done `#2e9e5b` `✓` key `5` done. `doneStatusId: 'done'`.
  - types: `problem` Problem `!`; `request` Request `?`; `action` Action `▶`; `decision` Decision `◇`; `context`
    Context `ℹ`; `retro` Retro point `↻`.
  - fields: `due` Due date `date`; `outcome` Outcome `text`; `share` Share with `text`.
  - relation types: `DEFAULT_RELATION_TYPES`; zones `[]`; no widgets.
  - setup description (the board's), exact copy:
    ```
    Act & Respond · 30 minutes, 2 or 3 times a week · MT + facilitator.
    1. Check-in: is everyone here and focused? What do we do better this time (last retro point)?
    2. Inbox: new problems and requests, put up before the session. Explain your own card; each one ends in an action or a decision.
    3. Ongoing actions: an update per person.
    4. Important context: developments, insights, successes worth sharing.
    5. Closure: are your actions and decisions on the board? What should others know, and how do we tell them? One retro point.
    At the wall we see, learn and do together: no more than 2 minutes per item.
    ```
- [x] **Step 4: Run** `bunx vitest run src/shared/templates src/shared/validate.test.ts` — Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(templates): template model and the Act & Respond built-in`.

### Task 2: Templates in accounts storage

**Files:**
- Modify: `src/shared/org.ts` (`OrgEvent` + `EVENT_TYPES`), `src/shared/accounts.ts` (`AccountsExport.templates?:
  BoardTemplate[]`), `src/server/storage/backend.ts`, `src/server/storage/schema.ts` (migration 8),
  `src/server/storage/file.ts`, `sqlite.ts`, `postgres.ts`
- Test: `src/server/storage/accounts-contract.ts` (new `describe('board templates')`),
  `src/server/storage/migrate.buntest.ts`

**Interfaces:**
- Consumes: `BoardTemplate`, `parseBoardTemplate` (Task 1); `OrgLogDraft`, `orgDraft`.
- Produces on `AccountStorage`: `getTemplate(id: Id): Promise<BoardTemplate | null>`, `listTemplates():
  Promise<BoardTemplate[]>` (sorted by name, case-insensitive), `putTemplate(t: BoardTemplate, log: OrgLogDraft):
  Promise<void>`, `deleteTemplate(id: Id, log: OrgLogDraft): Promise<boolean>`; `exportAll()` adds `templates`,
  `importAll` takes them. Org events `{ type: 'template.set'; templateId: Id; name: string; version: number }` and
  `{ type: 'template.remove'; templateId: Id; name: string }`.
- Storage: table `board_templates(id TEXT PRIMARY KEY, state TEXT NOT NULL)` (migration id 8, both SQL backends via
  `MIGRATIONS`); file backend `templates.json` through `persist`, as `trackers.json`.

- [x] **Step 1: Write the failing contract tests** in `accounts-contract.ts`: put then get returns the template; list
  is sorted by name; put again replaces it (version 2) and writes a second `template.set` line; delete returns `true`
  then `false`, `getTemplate` → `null`, one `template.remove` line; the log line and the record land together (a put
  whose log draft is malformed — `event.type: 'nope'` — leaves no record, mirroring the tracker case); export/import
  round-trips `templates`. `migrate.buntest.ts`: a template survives `migrate-storage` from file to SQLite.
- [x] **Step 2: Run** `bunx vitest run src/server/storage/file.test.ts` and `bun test
  ./src/server/storage/sqlite.buntest.ts ./src/server/storage/migrate.buntest.ts` — Expected: FAIL.
- [x] **Step 3: Implement** the interface, migration 8, the three backends (Supabase rides on Postgres), the org events
  (and `EVENT_TYPES`). Follow `putTrackerConnection` in each backend line for line.
- [x] **Step 4: Run** the Step 2 commands, plus `TEST_POSTGRES_URL=postgres://postgres:postgres@localhost:54329/sa_test
  bun test ./src/server/storage/postgres.buntest.ts` (local container `sa-pg`) — Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(storage): board templates on every backend and in the organisation log`.

### Task 3: Template service, REST, and creating a board from a template

**Files:**
- Create: `src/server/templates/service.ts`, `src/server/templates/routes.ts`
- Modify: `src/server/store.ts` (`create` opts), `src/server/canvasStore.ts` (`createBoard` pass-through),
  `src/server/app.ts` (POST `/api/boards` takes `template`; mount routes), `src/server/main.ts` (construct the service)
- Test: `src/server/templates/routes.test.ts`, `src/server/app.test.ts` (create-from-template cases)

**Interfaces:**
- Consumes: Task 1 model, Task 2 storage, `orgAdminOnly`'s check (`isOrgAdmin`), `ROLE_DENIED`.
- Produces `class TemplateService` (constructed with `accounts: AccountStorage`, `store: BoardStore`, `now: () =>
  string`):
  - `list(): Promise<BoardTemplate[]>` — built-ins first, then organisation templates.
  - `get(id: Id): Promise<BoardTemplate>` — `CommandError('not_found', 'template "<id>" not found')`.
  - `save(p: Principal, input: { fromBoard: Id; name: string; description?: string }, actor: Actor):
    Promise<BoardTemplate>` — org admin, `read` on the board, board must be `main`; id `tpl-<newId>`; version 1.
  - `replace(p, id, fromBoard, actor)` (version + 1), `update(p, id, { name?, description? }, actor)` (version
    unchanged), `remove(p, id, actor): Promise<void>`.
  - Every write: built-in id → `CommandError('conflict', 'built-in templates can't be changed')`; non-admin →
    `CommandError('forbidden', ROLE_DENIED)`; `templateErrors` → `invalid` (name clash → `conflict`); logged with
    `orgDraft`.
- `BoardStore.create(id, title, opts & { template?: BoardTemplate })`: when set, `type` must be absent or equal to
  `template.boardType` (else `invalid`), `board = applyTemplate(createBoard(id, title), template)` before `access` and
  `init`; a validation failure is `invalid` `template "<name>" is invalid: <errors>`. `CanvasStore.createBoard` passes
  `template` through.
- REST (`createTemplateRoutes(service, principalOf)`): `GET /api/templates` → `[{ id, name, description, boardType,
  version, builtIn, outline }]`; `GET /api/templates/:id` → the template; `POST /api/templates` `{ fromBoard, name,
  description }` → 201; `PUT /api/templates/:id` `{ fromBoard }`; `PATCH /api/templates/:id` `{ name?, description? }`;
  `DELETE /api/templates/:id` → 204. `POST /api/boards` accepts `template: string`, resolved with `service.get` after
  the `createBoard` policy check (403 before 404).

- [x] **Step 1: Write the failing tests.** `routes.test.ts`: list shows `builtin-act-and-respond` first; member `save`
  → 403; admin `save` from a board with a value card and a card → the template has no value cards, no cards; name clash
  with `'ACT & RESPOND '` → 409; setup > 256 KB → 400 with `256 KB`; `replace` → version 2; `update` renames, version
  unchanged; every write to `builtin-act-and-respond` → 409; `DELETE` → 204 then `GET` → 404; the organisation log holds
  `template.set` ×2 and `template.remove` ×1 for those calls. `app.test.ts`: `POST /api/boards { template:
  'builtin-act-and-respond' }` → 201, lanes Inbox…Retro, `template.version` 1, creator is board admin; `{ template:
  'tpl-gone' }` → 404 and no board; `{ template, type: 'brainstorm' }` → 400; a stored template whose setup was made
  invalid in storage (status list emptied) → 400 `template "<name>" is invalid` and `GET /api/boards/<id>` → 404;
  creating from a saved template, then `replace` it: the existing board is unchanged.
- [x] **Step 2: Run** `bunx vitest run src/server/templates src/server/app.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement** the service, routes, `create` overlay and wiring (service built in `main.ts` and in the test
  app factory used by `app.test.ts`).
- [x] **Step 4: Run** the Step 2 command — Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(templates): save templates and create boards from them over REST`.

### Task 4: MCP tools, with a generic create_board

**Files:**
- Create: `src/server/mcp/templateTools.ts`
- Modify: `src/server/mcp/schema.ts` (`TOOLS`, `READ_TOOLS` gets `list_templates`, `get_template`),
  `src/server/mcp.ts` (dispatch; instructions), `src/server/mcp.ts` `ToolContext` (adds `templates: TemplateService`)
- Test: `src/server/mcp.templates.test.ts` (mirror `mcp.trackers.test.ts` setup)

**Interfaces:**
- Consumes: `TemplateService` (Task 3), `boardArg`, `canvasArg`, `reqString`/`optString`.
- Produces tools: `list_templates {}` → `[{ id, name, description, version, built_in, lanes, types }]`;
  `get_template { template }`; `save_template { board, name, description? }` → `{ template, version }`;
  `remove_template { template }`; `create_board { title, canvas?, template?, id? }` → `{ board, title, url }` (id
  defaults to the title's slug with `-2`, `-3`… on a clash, as `createNamedBoard` does; `createBoard` policy asked as
  REST does, twice).

- [x] **Step 1: Write the failing tests:** `list_templates` lists the built-in; `create_board { title: 'MT Finance',
  template: 'builtin-act-and-respond' }` makes a board with five lanes and returns its url; a second call with the same
  title gets id `mt-finance-2`; a member token's `save_template` → tool error `ROLE_DENIED`; an admin's `save_template`
  then `remove_template` work; `create_board` on a canvas where the policy refuses → tool error.
- [x] **Step 2: Run** `bunx vitest run src/server/mcp.templates.test.ts` — Expected: FAIL.
- [x] **Step 3: Implement** `templateTools.ts`, schema entries and dispatch; add a short `TEMPLATE_INSTRUCTIONS`
  paragraph to the server instructions.
- [x] **Step 4: Run** `bunx vitest run src/server/mcp` — Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(mcp): templates and a generic create_board`.

### Task 5: Client: template picker, Templates tab, Save as template

**Files:**
- Create: `src/client/overview/Templates.tsx`, `src/client/settings/SaveAsTemplate.tsx`
- Modify: `src/client/api.ts` (`fetchTemplates`, `saveTemplate`, `replaceTemplate`, `updateTemplate`,
  `removeTemplate`; `createBoard(..., template?: Id)`), `src/client/toolbar/NewBoardButton.tsx` (`NewBoardForm`
  template select), `src/client/overview/Overview.tsx` (`Tab` adds `'templates'`, `/?tab=templates`, org admin only),
  `src/client/settings/BoardSettings.tsx` (Save as template entry for org admin; `Created from template "<name>"
  (v<n>)` line when `board.template` is set)
- Test: `src/client/overview/Templates.test.tsx`, `src/client/toolbar/NewBoardButton.test.tsx` (create or extend),
  `e2e/templates.spec.ts` (access project)

**Interfaces:**
- Consumes: REST from Task 3.
- UI copy (exact): select label `Template`; first option `Blank`; option text `<name>` with the outline as its title
  attribute `Lanes: <a, b, …> · Types: <x, y, …>`; tab label `Templates`; settings button `Save as template…`; dialog
  fields `Name`, `Description`, radio `New template` / `Replace "<name>"`; delete confirm `Delete template "<name>"?
  Boards made from it keep their setup.`; built-ins show `Built in` and no actions.

- [x] **Step 1: Write the failing tests.** Component tests: `NewBoardForm` lists `Blank` then the templates from a
  mocked `fetchTemplates`, and sends `template` only when one is chosen; a 404 on create shows `template "<id>" not
  found` and keeps the title typed; `Templates` lists built-ins first with `Built in` and no buttons, renames an org
  template, deletes after confirm. `e2e/templates.spec.ts` (admin storage state): "+ Board" with template `Act &
  Respond` → the frame shows lanes Inbox, Actions, Decisions, Context, Retro; Board settings shows `Created from
  template "Act & Respond" (v1)`; Save as template `MT template` → it appears in `/?tab=templates` and in the "+ Board"
  select; as member Ann the Templates tab and Save as template are absent.
- [x] **Step 2: Run** `bunx vitest run src/client/overview src/client/toolbar` and `bunx playwright test
  e2e/templates.spec.ts --project access` — Expected: FAIL.
- [x] **Step 3: Implement** the API helpers and the three UI pieces, reusing the Users tab layout for Templates and the
  existing settings dialog styles.
- [x] **Step 4: Run** the Step 2 commands — Expected: PASS.
- [x] **Step 5: Commit** `✨ feat(templates): pick a template for a new board, manage templates, save a board as one`.

### Task 6: Docs and the full gate

**Files:**
- Modify: `CLAUDE.md` (status paragraph for templates PR 1), `docs/superpowers/specs/2026-11-16-board-templates-design.md`
  ("As built in PR 1": the provenance correction, anything that moved), this plan (roadmap checkbox).

- [x] **Step 1: Update the docs** as listed; CLAUDE.md gets one paragraph in the style of the others (what is built,
  key files, REST/MCP names, tests, design pointer).
- [x] **Step 2: Run the gate:** `bun run lint && bun run typecheck && bun run test && bun run build && bunx playwright
  test --project chromium --project access --project recovery --project card-types-removed` — Expected: all pass (PR 1
  touches no card rendering; the `performance` project is not required).
- [x] **Step 3: Commit** `📝 docs(templates): as built in PR 1`, then land with the project's ship-it skill.
