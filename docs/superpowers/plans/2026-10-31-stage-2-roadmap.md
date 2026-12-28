# Smartcards — Stage 2 Roadmap

Phase view of `2026-10-31-stage-2-backends-and-access.md`. Each phase is one feature branch in its own worktree, landing
through `/ship-it`. Hosted deployment wasn't part of this.

## Phase 1: Storage seam
- [x] Task 1: Move file persistence behind `StorageBackend`
- [x] Task 2: Backend contract suite

## Phase 2: SQLite
- [x] Task 3: `SqliteBackend`
- [x] Task 4: Storage URL setting
- [x] Task 5: `migrate-storage`

## Phase 3: Postgres
- [x] Task 6: `PostgresBackend`

## Phase 4: Supabase
- [x] Task 7: `supabase://`, verified against the owner's project (through the session pooler)

## Phase 5: Access
- [x] Task 8: Host, public URL and auth mode
- [x] Task 9: Account persistence
- [x] Task 10: OIDC login and sessions
- [x] Task 11: Roles and actors over REST
- [x] Task 12: Personal tokens and MCP
- [x] Task 13: Client sign-in and read-only mode
- [x] Task 14: Admin and token screens
- [x] Task 15: End-to-end proof and docs (real Entra login stays open until a tenant is provided)
