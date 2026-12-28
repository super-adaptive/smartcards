# Issue trackers plan (side stack T: #21, #22, #23)

Design: `../specs/2026-11-14-issue-trackers-design.md`. Roadmap: "Side stack T" in `2026-11-05-canvas-of-boards-roadmap.md`.
T1 is `trackers/01-import-export`; T2 and T3 are built on one branch off it, `trackers/02-sync` (T3's commits after
T2's). Test-first throughout; every test uses the fake tracker; no test calls the real GitHub API.

## T1: import/export (#21)

Shared model
- [x] `src/shared/trackers.ts`: `CardExternal`, `TrackerMapping`, `PublicConnection`, parsers and validation
- [x] `card.setExternal` command: apply, inverse, permissions (`write`), board-type ownership, history text
- [x] `validateBoard`: external shape and one card per provider+key on a board

Storage
- [x] `AccountStorage`: `getTrackerConnection`, `listTrackerConnections`, `putTrackerConnection(conn, log)`,
  `deleteTrackerConnection(boardId, log)`; organisation log events `tracker.set`, `tracker.remove`
- [x] File (`_accounts/trackers.json`), SQLite and Postgres (migration 7) backends; contract tests
- [x] `exportAll`/`importAll` carry connections, so `migrate-storage` copies them

Adapters
- [x] `TrackerAdapter` interface and `TrackerError` (`src/server/trackers/api.ts`)
- [x] In-memory fake tracker (`src/server/trackers/fake.ts`)
- [x] GitHub adapter over `fetch` (`src/server/trackers/github.ts`), tested with a mocked `fetch`
- [x] GitHub adapter checked against a real throwaway repository (2026-11-14, owner approved; import, export, pull
  requests, sync in, sync out and two-way all passed; see the design's "Verified against GitHub (2026-11-14)")

Service, REST, MCP
- [x] Import: query → one batch of creates/updates through `store.apply` as `tracker-<provider>`; idempotent by key
- [x] Export: cards or a lane; create once, update after; record keys even when a later call fails; per-board lock
- [x] REST `GET/PUT/DELETE /api/boards/:id/tracker`, `POST …/tracker/import`, `POST …/tracker/export`; 502 on tracker failure
- [x] MCP `get_tracker_connection`, `set_tracker_connection`, `remove_tracker_connection`, `import_issues`, `export_cards`
- [x] The secret never in a response, a board doc, a log line or the audit export (tests assert it)

Client
- [x] Board settings tab "Tracker": provider, target, credential (write-only), lane, status/type/people rows, Import and
  Export lane buttons
- [x] Card front marker (`ext-mark-<id>`) and back line (`ext-back-<id>`); mirror-guard variant in `e2e/card-faces.spec.ts`
- [x] Security review: links set only by the server's runs (undo/redo of a recorded link allowed, clearing allowed),
  export skips links without a run version, GitHub refuses to update a pull request, a stored token kept only for the
  same provider and repository

Proof
- [x] `e2e/trackers.spec.ts` on the access project against `e2e/fake-github.ts`
- [x] Design "As built in T1", CLAUDE.md, roadmap and open-tickets checkboxes

## T2: one-way sync (#22)

- [x] `sync: { direction: 'in' | 'out', everyMinutes }` on the connection; validation, REST, MCP and the Tracker tab
- [x] Polling runner in the server process: one run per board at a time, backoff on failure, stops on removal and close,
  injected clock; a sync out pushes 3 s after a board change
- [x] Direction `in`: import with `state: all`; actor `tracker-<provider>` self-initiated, principal the connection's saver
- [x] Direction `out`: export linked cards and new cards of the mapped lane that differ from their issue (D19)
- [x] Synced fields read-only on the board for direction `in` (shared apply refusal + editor read-only with reason);
  security review: no unlinking a locked card, a batch judged at its start and as it goes
- [x] Health in memory (D18), REST, MCP and the Tracker tab; Sync now
- [x] The T1 gap: a card marker in the issue body, adopted by the next export (D17)
- [x] Webhooks once hosted (only trigger a run sooner): deferred until hosting, tracked in #45
- [x] e2e: a change on the fake shows up on the board without a click, and a board change on the fake

## T3: bidirectional sync (#23)

- [x] `direction: 'both'`, refused unless the status mapping is reversible (`reversibleProblem`)
- [x] Echo suppression: per-field agreed hashes (`external.base`, D23); the runner's own entries never trigger it
- [x] Per-field last write wins (D24); the losing value as a note in the run's batch (`card.syncMarks`); a mark on both
  faces, cleared by opening the history (D25); card-faces variant
- [x] Unmappable changes never written across, flagged on the card once and in every run's health (D26)
- [x] e2e: edits on both sides, once each, no loop; a conflict visible in the card's history
- [x] Webhooks once hosted (only trigger a run sooner): deferred until hosting, tracked in #45
