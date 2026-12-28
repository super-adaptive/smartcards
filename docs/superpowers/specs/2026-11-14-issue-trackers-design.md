# Issue trackers (side stack T: #21, #22, #23)

Status: designed on 2026-11-14 for side stack T of `../plans/2026-11-05-canvas-of-boards-roadmap.md` (Phase G of
`../plans/2026-11-14-open-tickets.md`). One design for all three levels: T1 import/export (#21), T2 one-way sync (#22),
T3 bidirectional sync (#23). The vision is §10 of `2026-10-28-smartcards-design.md`. The owner asked to proceed
without an interview: every choice they should review is listed under "Decisions taken without the owner", and marked
**(D n)** where it is used. Plan: `../plans/2026-11-14-issue-trackers.md`.

## Intent

A board can be connected to an issue tracker: GitHub first, Linear and Jira later. The three levels build on each other.

- **T1, import/export.** Someone runs an import (issues become cards) or an export (cards become issues). Running it
  again updates what it made before and never duplicates, because a card keeps its issue's key.
- **T2, one-way sync.** The same import or export runs by itself, on a timer, in one direction per connection. The
  fields it owns are read-only on the receiving side.
- **T3, bidirectional sync.** Both sides are editable. Each change carries its source so it is never echoed back, and a
  field changed on both sides between two syncs follows one conflict rule.

The server stays the only writer of board data. Every change a tracker brings goes through the store's apply, as an
agent actor, and lands in the change log like any other write.

## The pieces

```
board settings "Tracker" tab ─┐            ┌─ REST /api/boards/:id/tracker…
MCP tools ────────────────────┼─ trackers ─┤
                              │  service   └─ store.apply(batch, agent actor)   → change log
                              │      │
                              │      └─ TrackerAdapter (github | fake)          → the tracker's API
                              └─ accounts storage: tracker connection (+ secret), organisation log line
```

- `src/server/trackers/api.ts`: the adapter interface and the shapes it speaks.
- `src/server/trackers/github.ts`: the GitHub adapter (REST v3 over `fetch`).
- `src/server/trackers/fake.ts`: an in-memory tracker that every test uses. `e2e/fake-github.ts` serves it over HTTP
  with GitHub's routes, so the e2e spec runs the real GitHub adapter against it.
- `src/server/trackers/service.ts`: import and export, the mapping, the per-board lock.
- `src/server/trackers/routes.ts` and `src/server/mcp/trackerTools.ts`: REST and MCP.
- `src/shared/trackers.ts`: `CardExternal`, `TrackerMapping`, the public connection shape and their validation.

## The adapter (D1)

```ts
interface TrackerIssue {
  key: string;            // stable, unique per provider: "owner/repo#12" on GitHub
  url: string;            // the issue in the tracker's own UI
  version: string;        // changes on every edit: GitHub's updated_at
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string[];
  assignees: string[];    // logins
}
interface IssueQuery { state?: 'open' | 'closed' | 'all'; labels?: string[]; limit?: number }
interface IssueDraft {
  title: string;
  body: string;
  state: 'open' | 'closed';
  labels: string[];        // the labels the mapping wants
  managedLabels: string[]; // every label the mapping knows; others on the issue are kept
  assignees?: string[];    // absent leaves the issue's assignees alone
}
interface TrackerAdapter {
  readonly provider: string;                     // "github"
  readonly label: string;                        // "GitHub"
  checkTarget(target: string): string | null;    // why a target is malformed, or null
  list(at: AdapterTarget, query: IssueQuery): Promise<TrackerIssue[]>;
  create(at: AdapterTarget, draft: IssueDraft): Promise<TrackerIssue>;
  update(at: AdapterTarget, key: string, draft: IssueDraft): Promise<TrackerIssue>;
}
interface AdapterTarget { target: string; secret: string }
```

The model is deliberately small: title, body, open or closed, labels, assignees. Every tracker has these. A tracker
with richer states (Linear's workflow states, Jira's statuses) maps them onto `state` plus a label-like value inside its
own adapter (revised by #53: `state` is the provider's own state name with an open/closed role, adapters add
`states` and `owns`; see `2026-11-16-linear-tracker-design.md`). A failure is a `TrackerError` with a short message and a kind (`auth`, `not_found`, `rate_limited`,
`invalid`, `unavailable`); its message never carries the secret or a raw response body.

Providers come in this order **(D2)**: GitHub (we use it, and its API needs only a personal token), then Linear, then
Jira. Only GitHub is built in T1.

## The connection (D3)

One connection per board, stored server-side in accounts storage on every backend and copied by `migrate-storage`:

```ts
interface TrackerConnection {
  boardId: Id;
  provider: string;         // a registered adapter
  target: string;           // GitHub: "owner/repo"
  mapping: TrackerMapping;
  secret: string;           // the credential; never leaves the server
  updatedAt: string;
  updatedBy: Id;            // the account that last saved it
}
```

- The file backend keeps them in `_accounts/trackers.json` (mode 0600, like tokens). SQLite and Postgres get a table
  `tracker_connections (board_id PRIMARY KEY, state)` in migration 7. `exportAll`/`importAll` carry them, so
  `migrate-storage` copies them with the accounts.
- The secret is stored as given, protected like the rest of the storage. It is never in a board doc, never in an API
  response, never in a log line, never in the audit export. What leaves the server is `PublicConnection`: the same
  record without `secret`, with `hasSecret: true`. **(D4)** Encryption at rest with a server key is left for hosting.
- Saving or removing a connection writes an organisation log line in the same unit: `tracker.set { boardId,
  provider, target, secret: 'set' | 'kept' }` or `tracker.remove { boardId }`. So who connected a board, and when the
  credential changed, is in the audit export, without the credential.
- Who **(D5)**: a board admin (`manageBoard`) saves and removes the connection. Anyone who can read the board reads the
  public connection. Import and export need `write` on the board, like any card edit: an editor uses the credential
  the board admin saved, but never sees it.
- Saving without a secret keeps the stored one only when the provider and the target both stay the same; a new
  connection, another provider or another repository needs the secret again (400 `a new repository needs its secret
  again`). So a token given for one repository is never pointed at another by whoever edits the connection later
  **(D16)**.
- A board's connection outlives nothing: deleting the board's canvas leaves the record, and a later board with the same
  id would not inherit it, because board ids are not reused. (Boards are never hard-deleted today.)

## `card.external` (D6)

```ts
interface CardExternal {
  provider: string;               // "github"
  key: string;                    // "owner/repo#12"
  url: string;                    // http(s), at most 2,000 characters
  importedVersion: string | null; // the issue version the last import read
  exportedVersion: string | null; // the issue version the last export wrote
  syncedAt: string;               // the last import or export that touched it
}
```

- Set by one validated command, `card.setExternal { cardId, external: CardExternal | null }`. Its inverse sets the
  previous value, so an import or export undoes like any other change.
- **Links are the server's own (D15).** A link names what an export updates with the board's credential, so a request
  may not set one: setting a link is refused with 403 (`a link to a tracker issue is set only by an import or export`)
  for every role, unless the write is an import or export run (the store marks those, and only for the tracker's own
  agent) or an undo or redo that puts back exactly a link this board's log recorded for that card. Clearing a link
  (`external: null`) needs only `write`. Export also skips a link that carries no import or export version.
- `validateBoard` checks the shape and that no two cards of a board share a provider and key. That rule is what makes
  import idempotent even under a race: a second card with the same key is refused as invalid.
- History reads it as `Linked to GitHub owner/repo#12` and `Unlinked from …`; version-only changes read `Synced with …`.
- **Front:** a small marker in the card's meta row at Close and after the title at Mid: the provider's short mark and the
  issue number (`GH #12`), with the full key as its title. It sits inside the front face, so it is hidden with it when the
  card flips (`e2e/card-faces.spec.ts` has the variant).
- **Back:** a line `GitHub owner/repo#12`, then `imported <time>` or `exported <time>`, and the URL.
- Clones show their card's marker (a clone draws its card).

## The mapping (D7)

```ts
interface TrackerMapping {
  laneId: Id | null;                                   // where imported cards land; null: the first lane
  statuses: { statusId: Id; state: 'open' | 'closed'; label: string | null }[];
  types: { typeId: Id; label: string }[];
  people: { personId: Id; login: string }[];
}
```

- **Status.** Each mapped board status names an issue state and, optionally, a label (`status:review`). Import picks the
  first row whose state matches and whose label is on the issue; failing that, the first row with that state and no
  label; failing that, the board's first status of role `open` for an open issue and the done status for a closed one.
  Export writes the row of the card's status: its state, and its label among the managed labels. An unmapped status
  exports as `open`, or `closed` when its role is `done` or `dropped`.
- **Type.** A type row maps a card type to a label, both ways. An issue with several mapped labels takes the first row.
- **Owner.** A people row maps a board person to a login, both ways. On import, the first assignee with a row becomes the
  owner; an issue with no mapped assignee leaves the owner as it is. On export, a card whose owner has a row sets the
  assignees to that login; otherwise they are left alone.
- **Title and description** map to the issue's title and body, always.
- Labels the mapping knows are the *managed* labels. Export replaces only those on an issue; any other label stays.
- The settings tab offers the board's statuses, types and people as rows. A row that names something the board no longer
  has is skipped and shown as such.

## Import (T1)

`POST /api/boards/:id/tracker/import { query?: { state, labels, limit }, laneId? }`, MCP `import_issues`.

- The query is the adapter's `IssueQuery` **(D8)**: open, closed or all (default open), labels (all must be on the issue),
  and a limit (default and maximum 200). GitHub reads `GET /repos/{o}/{r}/issues` page by page, skipping pull requests.
- For each issue, the card with that provider and key on the board is found:
  - none: `card.create` in the import lane (placed by the server, as an agent's card is), then `card.setExternal`;
  - one: `card.update` of the mapped fields that differ, `card.setStatus` when the mapped status differs, and
    `card.setExternal` when the issue's version moved. Position, lane, notes, relations and unmapped fields are never
    touched. A card that matches the issue needs no step.
- Everything goes in **one batch**: one change log entry, one undo step, all or nothing. No step at all writes nothing.
- The actor is `{ kind: 'agent', agentId: 'tracker-<provider>', initiative: 'request', onBehalfOf: <the user> }`, with
  the user as principal, so the queue turn checks their role again (`loginWrite`).
- A card deleted on the board comes back on the next import that finds its issue **(D9)**: the import's question is
  "make the board show these issues". Its old history stays with the deleted card.
- Import wins over board edits of mapped fields at T1: an import is a deliberate "take the tracker's version".

## Export (T1)

`POST /api/boards/:id/tracker/export { cardIds? | laneId? }`, MCP `export_cards`.

- The selection **(D10)** is either a list of card ids (1 to 100) or one lane (its cards, up to 100). Clones are skipped:
  their card belongs to another board.
- A card without `external` is created on the tracker; a card linked to this connection's provider and target is
  updated; a card linked elsewhere is skipped with the reason.
- The tracker calls run first, one card at a time. Then one batch of `card.setExternal` (with `exportedVersion`) records
  what was done. If a call fails part way, the cards already created are still recorded, then the failure is answered:
  a card is never created twice because its key was lost.
- Exports and imports of one board run one at a time (an in-process lock per board), so two clicks can't both create.
- An issue deleted on the tracker answers `not_found`; the card is reported, not re-created.

Both answer `{ created, updated, unchanged, skipped: [{ cardId | key, reason }], seq }`, where `seq` is the change log
entry (null when nothing was written). A tracker failure answers 502 with its short message; a refused credential says
`the tracker refused the credential`.

## T2: one-way sync

- A connection gains `sync: { direction: 'in' | 'out', everyMinutes: number } | null` (null: T1 behaviour only).
- **Polling first (D11).** Nothing is hosted yet, so a tracker can't reach the server: a runner in the server process
  polls each synced connection on its interval (minimum 2 minutes, default 5), with backoff on failure. Webhooks come
  once the server has a public URL; they only trigger the same run sooner.
- Direction `in` runs the import with `state: all` and the connection's query; `out` exports the cards changed since the
  last run (read from the change log, ignoring the runner's own entries) plus new cards in the mapped lanes.
- The actor is `{ kind: 'agent', agentId: 'tracker-<provider>', initiative: 'self' }`: no person asked. The principal is
  the connection's `updatedBy`, checked like any write, so a board admin who loses the role stops the sync.
- **Read-only fields.** With direction `in`, the mapped fields (title, description, status, type, owner) of linked cards
  are refused for everyone but the runner: the shared apply refuses `card.update`/`card.setStatus`/`card.toggleDone`
  that touch them (`"title" is synced from GitHub`), and the card editor shows them read-only with that reason.
  Position, notes, relations and unmapped fields stay editable. With direction `out` the tracker side is not ours to
  lock: tracker edits are overwritten on the next change (documented in the tab).
- **Health.** The connection keeps `lastRun { at, ok, error? }` (no secret, no response body). The Tracker tab shows it;
  a failed run is retried on the next tick; a run is one batch, so no card is ever half-synced.

## T3: bidirectional sync

- `direction: 'both'`. Each run reads the tracker's changes since the last run and the board's since the last run.
- **Echo suppression.** The runner's own board entries carry the actor `tracker-<provider>`; they are never exported.
  Issue versions the runner wrote are kept per card (`exportedVersion`); an issue whose version is the one we wrote is
  not imported.
- **Conflict rule (D12):** per field, last write wins, by the time each side recorded (the change log's `at`, the
  issue's `updated_at`). The value that lost is written into the same change log entry (`card.syncConflict { cardId,
  field, lost: { side, value, at } }`, inside the run's batch, no-op on the board), so history shows it, and the card
  gets a `conflict` marker on the back and a dot on the front until someone opens its history.
- **Reversible mapping.** `both` is refused unless the status mapping is a bijection: every board status maps to one
  (state, label) and no two to the same. An issue state or label with no row is flagged on the card and in health, never
  dropped silently.

## Decisions taken without the owner

1. **Adapter interface (D1):** a minimal issue model (title, body, open/closed, labels, assignees, version). Richer
   tracker states map onto it inside each adapter. Cost if wrong: Jira workflows may need a `state` that is a string.
   **Revised 2026-11-16 (#53):** the state is a string, the provider's own state name, with a coarse open/closed role
   beside it; adapters list their states and own their keys. See `2026-11-16-linear-tracker-design.md`.
2. **Provider order (D2):** GitHub, then Linear, then Jira. Only GitHub is in T1.
3. **Credential storage (D3, D4):** one connection per board in accounts storage, the secret in plain text inside it,
   protected like the storage; never in board docs, responses, logs or the audit export. Encryption at rest with a
   server key is deferred to hosting. A GitHub personal token (fine-grained, issues read/write on one repo) is the
   credential.
4. **Who may connect (D5):** board admins save and remove the connection; editors run import and export with it; anyone
   who reads the board sees the connection without its secret. The audit trail is an organisation log line.
5. **`card.external` and its marker (D6):** the shape above, a separate `card.setExternal` command (needs `write`, so
   undo works), uniqueness of provider+key per board in validation, a `GH #12` marker on the front and the details on the
   back.
6. **Status and field mapping (D7):** status by issue state plus an optional label; type by label; owner by login;
   title and description always. Only managed labels are replaced on export.
7. **Import query shape (D8):** state, labels and a limit (≤ 200). No free-text search in T1.
8. **Deleted cards come back on re-import (D9).**
9. **Export selection (D10):** card ids or one lane, at most 100 cards; clones and cards linked elsewhere are skipped.
10. **Import wins over board edits at T1.**
11. **T2 polling before webhooks (D11):** nothing is hosted, so polling every 5 minutes (minimum 2); webhooks later.
12. **T3 conflict rule (D12):** per-field last write wins, the losing value in the change log and a marker on the card.
13. **Errors:** tracker failures answer 502 with a short message; the server never forwards a tracker's response body.
14. **Agent id:** `tracker-<provider>` (so `tracker-github`), on request of the user at T1, self-initiated from T2.
15. **The GitHub API base URL** is server configuration (`SMARTCARDS_GITHUB_API_URL`, default
    `https://api.github.com`), never per connection, so a board admin can't point the server's requests elsewhere. The
    e2e spec uses it to reach the fake.

16. **Security review (D15, D16):** card links are set only by the server's runs (a confused-deputy fix: an editor could
    otherwise aim an export, with the board's token, at someone else's issue or a pull request), the GitHub adapter
    refuses to update a pull request, and a stored token is kept only for the same provider and repository.

## Testing

- Every service, REST and MCP test uses the in-memory fake tracker. The GitHub adapter is tested against a mocked
  `fetch` only. No test calls the real GitHub API.
- Storage contract tests cover the connection on file, SQLite and (with `TEST_POSTGRES_URL`) Postgres, and
  `migrate-storage` copies it.
- `e2e/trackers.spec.ts` runs on the access project against `e2e/fake-github.ts`.
- The GitHub adapter was checked once by hand against a real throwaway repository under the owner's own account, with
  the owner's approval (see "Verified against GitHub (2026-11-14)"). No automated test calls GitHub.

## As built in T1

Branch `trackers/01-import-export`. What exists:

- **Shared:** `src/shared/trackers.ts` (`CardExternal`, `TrackerMapping`, `TrackerConnection`, `PublicConnection`,
  `parseMapping`, `parseTrackerConnection`, `externalMark`, `externalName`). `Card.external` and the command
  `card.setExternal` (`commands.ts`; `write` in `permissions.ts`, `core` in the board-type registry, so a story map
  refuses it). `validateBoard` checks every link's shape and one card per provider and key. History reads `Linked to`,
  `Synced with`, `Unlinked from`.
- **Storage:** `AccountStorage` gained `getTrackerConnection`, `listTrackerConnections`, `putTrackerConnection(conn,
  log)` and `deleteTrackerConnection(boardId, log)`, each written with its organisation log line (`tracker.set` with
  `secret: 'set' | 'kept'`, `tracker.remove`) in one unit. File: `_accounts/trackers.json`; SQLite and Postgres:
  `tracker_connections` (migration 7). `exportAll`/`importAll` carry `trackers`, so `migrate-storage` copies them.
- **Server:** `src/server/trackers/` holds `api.ts` (adapter contract, `TrackerError`, `mergeLabels`), `fake.ts` (the
  in-memory tracker every test uses), `github.ts` (REST v3 over `fetch`; base URL from `SMARTCARDS_GITHUB_API_URL`,
  default `https://api.github.com`; follows `Link: rel="next"` only on its own origin; never forwards a response body;
  refuses to update a pull request), `plan.ts` (pure import plan and export draft), `service.ts` (`TrackerService`:
  connection, import, export, a per-board lock shared across services on one store) and `routes.ts`. REST:
  `GET /api/trackers`, `GET|PUT|DELETE /api/boards/:id/tracker`, `POST /api/boards/:id/tracker/import`,
  `POST /api/boards/:id/tracker/export`; a tracker failure is 502 with a short message. MCP (`src/server/mcp/trackerTools.ts`):
  `get_tracker_connection`, `set_tracker_connection`, `remove_tracker_connection`, `import_issues`, `export_cards`. A run
  is one batch through `store.apply` as `tracker-<provider>` on request of the user, with `loginWrite` and the store-only
  `trackerRun` marker.
- **Client:** Board settings has a **Tracker** tab (`src/client/settings/TrackerSection.tsx`): provider, repository,
  token (write-only; the field is empty after a save), import lane, a state and label per status, a label per type, a
  login per person, Save and Remove for board admins, Import issues (open, all or closed) and Export lane for whoever may
  edit. The card front shows `ext-mark-<id>` (`GH #12`, the key in its title) in the meta row at Close and after the
  title at Mid; the back shows `ext-back-<id>` (`GitHub owner/repo#12 · imported <time>` and the URL).
- **Tests:** `src/shared/trackers.test.ts`, `src/server/trackers/github.test.ts` (mocked fetch only),
  `src/server/trackers/routes.test.ts` (REST against the fake: idempotence, mapping, roles, partial failure, the lock,
  the security review), `src/server/mcp.trackers.test.ts`, the storage contract on every backend, `migrate.buntest.ts`,
  `TrackerSection.test.tsx`, `CardBack.test.tsx`. e2e: `e2e/trackers.spec.ts` (access project) and the
  `a card linked to a tracker issue` variant in `e2e/card-faces.spec.ts`, both against `e2e/fake-github.ts`, which
  `playwright.config.ts` starts on port 4038 (+ `E2E_PORT_OFFSET`) and points the main and access servers at.

Known limits:

- ~~**Not done:** the GitHub adapter has not been checked against a real repository.~~ Done on 2026-11-14, see
  "Verified against GitHub (2026-11-14)" after As built in T3.
- The Tracker tab sits in Board settings, which only board admins open, so an editor runs import and export over REST
  or MCP for now.
- ~~Export records links after its tracker calls; if the board write itself failed after an issue was created (the card
  deleted meanwhile), that issue's key is lost and a later export would create another.~~ Fixed in T2 (the card marker).
- The secret is stored as given (no encryption at rest yet); that is a hosting task.
- Board edits of mapped fields are overwritten by the next import (T1 semantics; T2 makes synced fields read-only).

## As built in T2

Branch `trackers/02-sync` (T2 and T3 on one branch, T3's commits after T2's). What exists:

- **The setting.** `TrackerConnection.sync: { direction: 'in' | 'out', everyMinutes } | null` (`parseSync`: 2 to 1,440
  minutes, default 5), saved with the connection by a board admin (REST `PUT /api/boards/:id/tracker`, MCP
  `set_tracker_connection { sync }`, the Tracker tab's Sync select and interval). Stored inside the connection's JSON on
  every backend, so no migration.
- **The runner** (`src/server/trackers/sync.ts`, `TrackerSync`): started in `main.ts` before anything is served, closed on
  shutdown before the store. It reads every connection at start, runs a synced one at once, then every `everyMinutes`; a
  saved or removed connection reschedules or stops it (`TrackerService.attachSync`, `refresh`). A sync out also runs 3 s
  after the last board change that isn't its own (debounced; the runner's own writes never trigger it). Runs of a board
  never overlap: a run takes the service's per-board lock, shared with import and export, and a trigger during a run
  queues one more. On failure the wait doubles with each failure in a row (the interval, then twice, four times…, at most
  an hour); a success goes back to the interval. Time comes from an injected `SyncClock` (tests drive it by hand); the
  e2e servers set `SMARTCARDS_TRACKER_MINUTE_MS=500` so a 2-minute sync runs every second.
- **A run** (`TrackerService.syncRun`) writes one batch through `store.apply` as `{ kind: 'agent', agentId:
  'tracker-<provider>', initiative: 'self' }` with the run marker, the principal being the connection's `updatedBy`, whose
  role is checked before (`authorize.may(…, 'write')`) and again in the queue turn (`loginWrite`). A failed run writes
  nothing but the links of issues the tracker already holds, so no card is ever half-synced.
  - `in`: lists every issue (`state: all`, up to 200) and applies the import plan.
  - `out`: the cards linked to this connection plus the unlinked cards of the mapped lane (or the first lane), at most
    100; an issue that already reads as its card is not sent (`issueMatches`), so a quiet board costs one listing. An
    issue gone from the tracker is reported for its card (skipped) and the run goes on.
- **Read-only fields (direction `in`).** The store holds a `SyncLock` per board (`setSyncLock`, set by the runner) and
  passes it to the shared apply for new writes only. On a card linked to an issue of the connection's provider and
  repository, `card.update` of title, description, type or owner (the last two only when the mapping has rows for them)
  and `card.setStatus`/`card.toggleDone` are refused for everyone but the run: 403 `"title" is synced from GitHub`.
  Position, priority, notes, relations and custom fields stay editable. The card editor reads the lock (`useSyncLock`,
  one fetch per board, only for a linked card) and shows those fields read-only with `Title, Description, Status synced
  from GitHub: change them there.` (`cm-synced`).
- **Security review (T2).** While a card is locked, a request may not clear or change its link either (`the link is
  synced from GitHub: change the sync direction or remove the connection to unlink`), and inside a batch a card counts as
  locked when it was locked as the batch began **or** is locked now: unlinking first frees nothing, and a card a step
  brings back linked is covered for the later steps. Restoring a deleted card is only ever the exact logged inverse (the
  store's restore check), so it can't edit a synced field on the way back.
- **Health.** Kept by the runner in memory: `{ lastRun: { at, ok, error?, created, updated, skipped }, nextRunAt,
  running, failures }`. REST `GET /api/boards/:id/tracker` answers `{ connection, health }`; `POST
  /api/boards/:id/tracker/sync` runs it now (anyone who may edit); MCP `get_tracker_connection` carries `health` and
  `sync_tracker_now` runs it. The Tracker tab shows `Last sync 14:05: 2 new, 0 updated · next 14:10`, or the failure with
  its retry time, refreshed every 5 s while open, and Sync now.
- **The T1 gap, closed with a card marker (D17).** Every issue the board writes (create and update) ends its body with
  `<!-- smartcards:card <boardId>/<cardId> -->` (URI-encoded ids; an HTML comment GitHub doesn't render). An export
  of an unlinked card first reads the tracker's listing and adopts an issue carrying its marker instead of creating one,
  so a create whose link write was lost (a crash, the card deleted meanwhile) never makes a second issue. Imports strip
  the marker, so it never reaches a card, and comparisons ignore it. The marker is tracker text anyone may edit: it is
  read only from the characters `encodeURIComponent` writes, a malformed one reads as malformed (never throws) and is
  reported in the run's skipped list, and adoption only takes an issue of the connection's own repository that no other
  card links.
- **Tests:** `src/server/trackers/sync.test.ts` (hand-driven clock: runs without a click, the lock over REST, backoff and
  health, the principal losing the role, a sync out with debounce and no echo, no overlap, stopping, the adopted issue,
  the unreadable marker), `plan.test.ts`, the lock cases in `src/shared/trackers.test.ts`, `mcp.trackers.test.ts`,
  `TrackerSection.test.tsx`, `CardEditor.sync.test.tsx`; e2e: two sync tests in `e2e/trackers.spec.ts`.

Known limits:

- Health is in memory: after a restart it reads "Not synced yet" until the first run, which comes at once. The runs
  themselves are in the change log.
- A sync reads at most 200 issues (one listing), every state.
- The marker is visible in an issue's raw Markdown, and a body edited on the tracker may drop it; it is only needed
  until the link is recorded.
- A deleted card of a sync in comes back on the next run (D9), with a new id.
- Webhooks are not built: nothing is hosted, so the tracker can't reach the server (D11). They would only trigger a run
  sooner.

## Decisions taken without the owner (T2, T3)

17. **The T1 gap is closed by a marker in the issue body (D17)**, not by a pending-key journal: the marker survives a
    crash at any point (also between the tracker's answer and anything we write), needs no new storage on three
    backends, and costs one listing per export with unlinked cards. Cost if wrong: a hidden comment in every issue body.
18. **Health in memory (D18)**, not in storage: writing the connection on every run would log an organisation line each
    time. The change log keeps what each run changed.
19. **Sync out scope (D19):** linked cards plus the unlinked cards of the mapped lane (the first lane when unset), at
    most 100 per run; pushes come 3 s after the last board change, and every interval as a safety net.
20. **Backoff (D20):** the interval, doubled per failure in a row, at most an hour.
21. **Locked fields (D21):** title, description and status always; type and owner only when the mapping has rows for
    them. Unlinking a locked card is refused too; turning the sync off or removing the connection frees it.
22. **Sync now (D22)** for whoever may edit the board, like import and export.

## As built in T3

Same branch, `trackers/02-sync`, after T2's commits. What exists:

- **Direction `both`.** Saved only with a reversible status mapping (`reversibleProblem` in `src/shared/trackers.ts`):
  every board status has exactly one row and no two rows read the same on the tracker (state and label, without regard
  to case); otherwise 400, e.g. `two-way sync needs every status mapped: "Blocked" has no state`. Nothing is locked on
  the board. The runner treats it like a sync out for timing (a run at once, every interval, and 3 s after a board change
  that isn't its own) and like both directions for content.
- **The agreed hashes.** A link made or settled by a two-way run carries `external.base`: per synced field, a short hash
  (`syncHash`, cyrb53) of the value both sides last agreed on, in board terms (status, type and owner by id; '' for no
  type or owner; the description without the card marker). A side whose value no longer hashes to it changed since.
- **A run** (`TrackerService.twoWay`, planned per card by `planTwoWayCard` in `src/server/trackers/twoWay.ts`):
  1. unlinked cards of the mapped lane become issues (adopting a marked one), with the hashes of what they read;
  2. each linked card is settled field by field against its issue: equal values agree; else the side that changed wins;
     both changed: the later change wins, the board's time being the change log's latest entry that wrote that field of
     that card (not counting the runner), the tracker's the issue's version (`updated_at`), a tie to the tracker. The
     board's steps for the fields the tracker won and one push of the issue as the merged values read go out; the link
     gets the new hashes and versions;
  3. issues no card shows become cards in the mapped lane, with the hashes of what the issue read.
  The tracker calls come first, then one batch; a card whose push failed gets no step at all (its hashes never claim a
  value the tracker doesn't have); `not_found` skips that card, any other failure ends the run with what was done.
  A link without hashes (made before T3) takes the tracker's values when the issue moved since the last run, the board's
  otherwise; from then on it has hashes.
- **Echo suppression.** What a run writes is what both sides then agree on, so the next run finds both sides equal to
  the hashes and does nothing (the e2e spec waits several runs and sees neither side move). The runner's own entries
  (`tracker-<provider>`) never trigger it and never count as the board's side of a conflict.
- **Conflicts (D12).** The losing value goes into the run's batch as `card.syncMarks { cardId, marks, note: { kind:
  'conflict', field, lost: { side, value, at }, kept: { side, at } } }` (the value cut at 2,000 characters). History
  reads `Sync conflict on title: the board's later change was kept; GitHub's “Their title” was overwritten`. A note is
  the run's alone (403 `a sync note is written only by a tracker sync` for a request); marks without a note are any
  editor's, which is how they are cleared.
- **The mark.** `Card.syncMarks: { kind: 'conflict' | 'unmapped', field, at }[]` (at most 20, validated). A dot on the
  front (`sync-mark-<id>`, red for a conflict, amber for an unmapped value) at Mid and Close, a line on the back
  (`sync-back-<id>`, `Sync conflict: title · Not synced: status`), the card-faces variant `a card a two-way sync flagged
  (sync mark)`. Opening the card's History tab clears them, once per open, for whoever may edit (a viewer's look clears
  nothing); the clear is an ordinary change (`Sync marks cleared`), so ⌘Z puts them back.
- **Unmappable changes are flagged, never dropped.** A value with no mapping on either side is never written across: an
  issue state and labels no status row reads (`status: issue #3 is open with labels wontfix, which no status maps to`),
  an assignee with no person, a board status, type or owner with no row. The field is left as it is on both sides, the
  card gets an `unmapped` mark with a note in the change log (`Not synced: …`), once until someone clears it, and every
  run lists it in the health's skipped list. Type labels are read as "no type" when an issue has none, so removing the
  label on the tracker clears the board's type, and the other way round.
- **Webhooks** stay out: nothing is hosted (D11).
- **Tests:** `src/shared/trackers.twoWay.test.ts`, the two-way describe in `src/server/trackers/sync.test.ts` (the
  mapping refusal, edits each way once with no loop, a conflict won by each side with its history line, unmapped flags
  once), `CardBack.test.tsx`, `CardEditor.sync.test.tsx`; e2e: the two-way test in `e2e/trackers.spec.ts` and the
  card-faces variant.

Known limits:

- The tracker's time is the issue's, not the field's: GitHub moves `updated_at` for a comment too, so a comment on the
  tracker can make its side "later" in a conflict.
- A card deleted on the board comes back from its issue on the next run (D9); deleting an issue on the tracker leaves
  the card, reported as not in the listing.
- The board's side of a conflict is timed from the change log in memory; a card changed only by a migration counts as
  its creation time.
- At most 200 issues and 100 new cards per run, as in T2.

## Verified against GitHub (2026-11-14)

One check by hand, approved by the owner, against a private
throwaway repository with the owner's `gh` token. The server ran locally on a seeded `file:` store with
`SMARTCARDS_TRACKER_MINUTE_MS=2000` and the real API (no `SMARTCARDS_GITHUB_API_URL`). Everything went over the
app's REST API as the organisation admin. No code changed. Every step passed.

- **Connection.** Saved with provider `github`, the repository, the token and a mapping of all five statuses (In progress
  to `status:review`, Done to closed) and Risk to `type:bug`. The answer had `hasSecret: true` and no secret. The token
  was in no answer of the tracker, board, changes, history, canvas and `/api/audit` routes, and not in the server log.
- **Import.** Four issues (one plain, one with `status:review`, one with `type:bug`, one closed) became four cards in the
  mapped lane with the right status and type, in 0.5 s. A second import wrote nothing (`seq: null`). After a title edit
  with `gh`, the next import updated that one card.
- **Export.** A new card (In progress, Risk) became issue #5 with both labels and the hidden card marker at the end of
  its body; the card's description has no marker. A second export updated #5; no second issue was made.
- **Pull requests.** A real pull request (#6) was never imported, also not by the syncs. The adapter's `update` on #6
  refused after one GET, before any PATCH. A request setting a card's link to #6 got 403.
- **Sync in.** A title edit, a close and a label added on GitHub reached the card in 1 to 3 s. A request changing the
  title or status of a linked card got 403 `"title" is synced from GitHub`.
- **Sync out.** A board title edit and a move to Done reached the issue in about 5 s (the 3 s debounce plus the run).
  Done closed the issue and removed `status:review`; `type:bug` stayed.
- **Two-way.** The first run gave every link its agreed hashes and changed nothing. A GitHub-only title edit and a
  board-only description edit both crossed in one run. Status changed on both sides, the board's a second later: the
  board's value was kept, the card got a `conflict` mark and history read `Sync conflict on status: the board's later
  change was kept; GitHub's “Blocked” was overwritten`. Title changed on both sides, GitHub's two seconds later: GitHub's
  value was kept, with the mirror history line. A new card in the mapped lane became an issue and a new issue became a
  card. Two runs in a row afterwards wrote nothing.
- **Health.** `lastRun` showed the time, `ok: true` and the counts after each run, `failures: 0`, and the next run time.

GitHub quirks seen:

- `updated_at` moves on a comment (seen: 22:51:47 to 22:53:32), so a comment makes a two-way run write a "Synced with"
  line (a version-only link change) and makes the tracker side "later" in a conflict, as the T3 limit says.
- `updated_at` also moves on a PATCH that changes nothing, so every T1 re-export writes a version-only link change.
- `updated_at` has whole seconds only. A board change and a tracker change in the same second compare by the tracker's
  truncated time, so the board can win a conflict the tracker made a fraction later.
- A new issue is missing from the listing for a few seconds. An issue made with `gh` was not picked up by a run 3 s
  later, only by the next one. An issue a run had just made read `… is not in the tracker's listing` in the health of a
  run 3 s later, then cleared. Nothing is lost or doubled; it costs a run. Edits show in the listing at once.
- The REST API creates a label that doesn't exist yet when an issue is written with it (the export made `status:decide`);
  `gh issue edit --add-label` refuses an unknown label instead.

Not checked: the `unmapped` flag (a two-way mapping of every status leaves no unmapped issue state with these labels;
the tests cover it), owner mapping (no second GitHub account), and the 200-issue limit.

## Decisions taken without the owner (T3)

23. **Per-field agreed hashes (D23)** decide which side changed, instead of reading both sides' histories: they need no
    cursor, survive restarts, and make echo suppression fall out (what was written is what agrees). Cost: a few short
    strings per linked card.
24. **Times for last write wins (D24):** the board's from the change log per field, the tracker's from the issue's
    `updated_at`; a tie goes to the tracker.
25. **Marks clear when the history is opened (D25)** by someone who may edit, as an ordinary change that undoes; a note
    can only come from a run.
26. **Unmappable values (D26)** are never written across and flagged once per field until cleared, and listed in every
    run's health.
27. **First two-way run of an older link (D27):** the tracker's values when the issue moved since the last run, the
    board's otherwise.
