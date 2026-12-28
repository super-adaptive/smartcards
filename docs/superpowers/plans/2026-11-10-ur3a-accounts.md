# Phase 3a · Accounts and sign-in always on Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or
> superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Everyone signs in, with a stored e-mail and password (or OIDC when it is configured). The no-login mode and
the identity picker are gone. A realistic "Meridian Freight" seed fills an empty store, and every Playwright spec runs
signed in.

**Architecture:**
- Passwords are a new field on the existing `User` record in the accounts storage, so every backend and
  `migrate-storage` carry them with little new code.
- Password sign-in is a second way into the existing session machinery (`createSessions`); OIDC stays the other way.
- Removing no-login means `auth` is always created and every `!principal` branch on the server and every
  `auth === 'none'` branch in the client goes.
- **Roles do not change in 3a (owner ruling R1).** Groups, SUPERADMIN and `effectiveRole` stay as built in PR 5. The
  only addition is account kind `viewer`, which can never write. 3b rewrites the roles.

**Tech Stack:** TypeScript, Bun (`Bun.password`, argon2id), Hono, React, Vitest, `bun test`, Playwright.

**Spec:** `docs/superpowers/specs/2026-11-10-user-review-design.md` §2.4. The parts this plan covers are "Sign-in is
always on", "Accounts", "Test seed" and "Tests move to signed-in"; roles, groups and audit are 3b. Roadmap:
`docs/superpowers/plans/2026-11-10-user-review-roadmap.md`, phase 3a. Branch `ur/3a-accounts`, from `main` at `6d65931`.

## Rulings (pre-flight)

| # | Ruling | Why |
|---|---|---|
| R1 | Roles stay as built in PR 5. New accounts get VIEWER as today (`migrateUser`). The no-login specs sign in as the org admin (SUPERADMIN), which behaves like no-login did. 3b switches them to a member. | Owner, this session. 3a can land alone without anyone gaining or losing a right. |
| R2 | `User.kind?: 'member' \| 'viewer'`, read through `accountKindOf(user)`; absent means `member`, and nothing is written to existing accounts. A viewer's `effectiveRole` is capped at `viewer` (and SUPERADMIN is refused for a viewer). | Same pattern as `boardTypeOf`; no migration. |
| R3 | `User.superadmin` keeps its name in 3a; the UI says "Organisation admin". 3b renames it along with the role rewrite. | One storage change with the semantic change, not two. |
| R4 | Local accounts: `issuer: 'local'`, `subject` = the e-mail in lower case, id `userIdFor('local', email)`, unless the seed passes a fixed id. E-mail is unique, case-insensitive, among non-null e-mails. An OIDC user whose e-mail would collide is stored with `email: null`. | Reuses the `(issuer, subject)` key; keeps "e-mail is the sign-in name" true. |
| R5 | The sign-in page is server-rendered HTML in the style of the existing pages in `oidc.ts`. `GET /auth/login` shows it (it no longer redirects); `GET /auth/oidc` starts the provider flow that `/auth/login` used to start. | Works before the SPA loads; the client's 401 redirect stays `/auth/login?returnTo=`. |
| R6 | A password set by someone else (the admin's initial password or reset, the printed one-time bootstrap password) sets `mustChangePassword: true`. The next sign-in lands on `/auth/change-password` before anything else. Every `/api` call under such a session gets 403 `password change required`. Passwords given through `SMARTCARDS_ADMIN_PASSWORD` or the seed do not set the flag. | "One-time password" means it can be used only once. |
| R7 | Rate limit: in memory, per process. A failure counts against the lower-case e-mail and the client address (`server.requestIP`). Ten failures in a sliding 15 minutes on either refuse with 429 and the page text `Too many failed sign-ins. Try again in N minutes.` A success clears that e-mail's count. | Spec "10 per 15 minutes". One process serves everything (stage 3). |
| R8 | A wrong e-mail, a wrong password, or an account without a password all answer `E-mail or password is wrong.` For an unknown e-mail the server still verifies against a fixed dummy hash, so the timing doesn't give the e-mail away. A disabled account shows the existing DISABLED page, but only after a correct password. | No account enumeration. |
| R9 | Passwords are 10 to 200 characters. | Spec minimum 10; the cap bounds argon2 work. |
| R10 | `passwordHash` never leaves the server. Every user in a response goes through `publicUser(user)`. | Review Focus 1. |
| R11 | `--auth` is removed. `--auth` with any value fails with `--auth is gone: sign-in is always on (OIDC turns on when SMARTCARDS_OIDC_* are set)`. OIDC is on when all three `SMARTCARDS_OIDC_*` variables are set, and refused when only some are. The loopback/https checks that applied to `--auth oidc` now apply always: non-loopback needs an https `--public-url`. | Spec: sign-in always on, OIDC optional. |
| R12 | Bootstrap at start, while no account has `superadmin`, with `--admin <email>`: an existing account with that e-mail becomes SUPERADMIN (a role-change line, as today). Otherwise a local member account is created with the password from `SMARTCARDS_ADMIN_PASSWORD`, or a generated 20-character one-time password printed once to stdout (R6). A store with no accounts and neither `--admin` nor OIDC refuses to start: `No one can sign in: start with --admin <email>`. | Spec bootstrap. Kept: the OIDC `--admin` match at sign-in. |
| R13 | `/api/me` loses `auth`. It is `{ user: { id, name, email, superadmin, kind, mustChangePassword }, oidc: { label } \| null, roles?, groups? }`. | No mode left to report. |
| R14 | Changing your own password (`POST /api/me/password { current, next }`) ends every other session of that user. An admin reset ends all of that user's sessions. Neither touches tokens. | A leaked session stops working; agents keep running. |
| R15 | `bun run seed --org` uses a seed-only clock through `StoreOptions.now`. Changes go back-dated over the six weeks before a fixed `SEED_NOW = '2026-11-02T09:00:00Z'`, so seeded histories are the same on every run. Groups give the board admins their boards (R1): one group per board-admin set, Bob's group with Carol as EDITOR. 3b's migration turns that into the spec's roles. | Spec "seed-only clock". |
| R16 | E2E: one Playwright `setup` project signs in once per role, through the sign-in page on the web origin and `POST /auth/password` on the API origin. It saves `e2e/.auth/<role>.json` (both cookies) and creates a personal token saved in `e2e/.auth/<role>.token`, which REST calls that must carry an agent actor use. `e2e/.auth/` is git-ignored. | Spec: one sign-in per role, not per test. |
| R17 | `bun run simulate` signs in as an admin given by `--email`/`--password` (default the seeded admin) and creates `sim-<n>@example.test` accounts through the admin API if they are missing. Each simulated user signs in with its own session, so presence still shows N people. | The crowd test needs N distinct people. |
| R18 | The e2e servers run `seed --org` on their empty store before the API starts. The chromium server runs it after the existing `seed-demo.ts` perf runs; `seed --org` refuses a store that already has accounts, not one that already has boards. `bun run dev` runs it when the store has no accounts. | Spec "How it's run". |

## Global Constraints

- Every REST, MCP and socket call needs a session or a personal token. Agents act with their token owner's rights.
- Passwords are hashed with `Bun.password.hash(pw, { algorithm: 'argon2id' })` and checked with `Bun.password.verify`.
- Every backend (`file:`, `sqlite:`, `postgres://`, `supabase://`) stores the new fields. `migrate-storage` copies
  them. The SQL backends get migration 5 in `src/server/storage/schema.ts`.
- Role checks go through `src/server/auth/authorize.ts` and are checked again inside the queue turn. 3a removes only
  the `!principal` allowances.
- The lock order is unchanged. 3a adds no new queue.
- The seed writes through `store.canvases.createBoard` / `store.apply` / the canvas apply, so every change is logged
  with an actor. Its ids are fixed (below); its passwords are fixed and documented.
- Seed accounts (password for all: `meridian-2027!`):
  - `admin@example.test` (Org Admin, id `u-admin`, superadmin)
  - `ann@example.test` (Ann Visser, `u-ann`)
  - `bob@example.test` (Bob Jansen, `u-bob`)
  - `carol@example.test` (Carol de Wit, `u-carol`)
  - `dana@example.test` (Dana Peters, `u-dana`)
  - `erik@example.test` (Erik Smit, `u-erik`)
  - `frank@example.test` (Frank Mulder, `u-frank`)
  - `grace@example.test` (Grace Hendriks, `u-grace`)
  - `viewer@example.test` (Hannah Bakker, `u-viewer`, kind viewer)
  - token "Planning agent" owned by `u-dana`
- Seed canvases:
  - `obeya` ("Obeya 2027"), with areas `commercial`, `operations`, `technology` and `finance-risk`
  - `sandbox` ("Sandbox"), with one board `sandbox-board`
- Seed boards:
  - `customer-experience`
  - `partner-ecosystem`
  - `network-fleet`
  - `data-platform`
  - `finance-risk`
  - the story map `customer-experience-map`
- Performance budgets (p95 < 50 ms) hold on the first attempt, signed in. The performance specs never retry. The crowd
  flake at `performance-crowd.spec.ts:80` (ticket #38) is reported, not retried around.
- E2E runs in this worktree use `E2E_PORT_OFFSET=500`. Subagents run Playwright in the foreground only, never under
  `timeout`.
- Commits: `emoji type(scope): …` with a body that says why, ending with the `Claude-Session:` trailer.
- UI text in English, 24-hour times.

## Review Focus

1. **`passwordHash` in a response.** Every route that returns a user (`/api/me`, `/api/admin/users*`, the
   `/api/canvases/:id/people` list) must contain no `passwordHash` and no `mustChangePassword` of another user. Test in
   Task 3: walk every user-returning route and assert there is no `passwordHash` key.
2. **The same e-mail in another case** (`Ann@Example.test`). It signs into `ann@example.test`, and creating it again is
   refused with 409 `e-mail already in use`. Tests in Task 1 (storage) and Task 3 (route).
3. **A disabled user with a live session or a token.** Disabling still ends sessions and refuses tokens as today, and
   password sign-in refuses after a correct password. Test in Task 2.
4. **`returnTo` pointing off-site** (`//evil.test`, `https://evil.test`). After password sign-in the browser lands only
   on a same-origin path, otherwise on `/`. This is the same rule the OIDC flow already applies; reuse it. Test in
   Task 2.
5. **An OIDC sign-in whose e-mail matches a local account but is *not* verified.** It must not sign into the local
   account; it creates a separate member account with `email: null` (R4). Test in Task 2.

---

### Task 1: Passwords and kinds in the accounts storage

**Files:**
- Modify: `src/shared/accounts.ts` (`User`, `parseUser`, new helpers)
- Modify: `src/server/storage/backend.ts:40-104` (`AccountStorage`)
- Modify: `src/server/storage/file.ts:435` (`FileAccounts`), `sqlite.ts:352`, `postgres.ts:678`, `schema.ts` (migration
  5)
- Modify: `src/shared/permissions.ts:51` (viewer cap)
- Test: `src/server/storage/accounts-contract.ts` (shared contract), `src/shared/accounts.test.ts`,
  `src/shared/permissions.test.ts`, `src/server/storage/migrate.test.ts` (or the existing migrate-storage suite)

**Interfaces:**
- Produces, in `src/shared/accounts.ts`:
  - `AccountKind = 'member' | 'viewer'` and `ACCOUNT_KINDS`.
  - `User` gains `kind?: AccountKind`, `passwordHash?: string` and `mustChangePassword?: boolean`.
  - `accountKindOf(user: Pick<User,'kind'>): AccountKind`.
  - `normalEmail(email: string): string`: trimmed and lower case.
  - `publicUser(user: User): Omit<User, 'passwordHash'>`.
  - `LOCAL_ISSUER = 'local'`.
  - `passwordProblem(pw: string): string | null`, which returns `null`, `'Use at least 10 characters.'` or
    `'Use at most 200 characters.'`.
- Produces, on `AccountStorage`:
  - `findUserByEmail(email: string): Promise<User | null>`, which matches case-insensitively.
  - `putUser` refuses a second user with the same non-null normalised e-mail by throwing `EmailInUseError` (exported
    from `backend.ts`).
  - `setPassword(id: Id, hash: string, mustChange: boolean): Promise<User | null>`, which returns null for an unknown
    id.
  - `setKind(id, kind, stamp: AccessStamp): Promise<AccessChange>` writes a role-change line
    `kind member -> viewer`, and is refused as `last-admin`-style `{outcome:'superadmin-viewer'}` when the user is
    superadmin.
- Produces, in `src/shared/permissions.ts`: `Account` becomes `Pick<User,'id'|'disabled'|'superadmin'|'kind'>`, and
  a viewer-kind account never gets more than `'viewer'` from `effectiveRole`. The client's `roles.ts` passes
  `me.user.kind` through.

- [x] **Step 1: Write the failing tests.**
  - Contract (runs on every backend): `findUserByEmail('ANN@example.test')` finds the user stored as
    `ann@example.test`; a second `putUser` with `Ann@example.test` throws `EmailInUseError`; two users with
    `email: null` both store.
  - `setPassword` round-trips `passwordHash` and `mustChangePassword` through a close and reopen.
  - `exportAll`/`importAll` carry `kind`, `passwordHash` and `mustChangePassword`.
  - `parseUser` accepts the three new fields and rejects `kind: 'guest'` (`user has an unknown kind "guest"`).
  - `effectiveRole` for `{ kind: 'viewer' }` who is an EDITOR of the owning group returns `'viewer'`.
- [x] **Step 2: Run them and see them fail.** Run `bun run test -- accounts permissions` and the backend suites with
  `bun test src/server/storage` (Postgres via the Docker container in the hand-over, with `TEST_POSTGRES_URL` set).
- [x] **Step 3: Implement.** The new fields live inside the existing `state` JSON column. Migration 5 adds
  `email_lower TEXT` and a unique index `users_email_lower` on non-null values to both SQL schemas, backfilled from
  `state`. `EmailInUseError` is raised from a unique-constraint violation, or from a scan on `file:`.
- [x] **Step 4: Run the tests and see them pass,** including `migrate-storage` (file → sqlite → postgres keeps the
  three fields).
- [x] **Step 5: Commit.** `✨ feat(accounts): passwords, kinds and e-mail lookup on every backend`

### Task 2: Password sign-in

**Files:**
- Create: `src/server/auth/passwords.ts` (hash, verify, dummy verify, rate limiter)
- Create: `src/server/auth/signInPage.ts` (sign-in and change-password HTML)
- Modify: `src/server/auth/oidc.ts` (route table; `signIn` e-mail match; split `/login` per R5)
- Test: `src/server/auth/passwords.test.ts`, `src/server/auth/password-routes.buntest.ts` (or extend the OIDC
  `bun test` suite)

**Interfaces:**
- Consumes: Task 1's storage methods, `createSessions(...).start(userId)`, and the existing same-origin `returnTo`
  check in `oidc.ts`.
- Produces:
  - `hashPassword(pw): Promise<string>`.
  - `verifyPassword(pw, hash | undefined): Promise<boolean>`, which verifies against a dummy hash when `hash` is
    undefined and returns false.
  - `createSignInLimiter(now: () => number)`, which returns `{ check(email, ip): { ok: true } | { ok: false;
    retryInMin: number }, fail(email, ip), succeed(email) }`.
  - Routes under `/auth`:
    - `GET /login?returnTo=`: the page. It has fields `email` and `password`, a button "Sign in", and the link "Sign in
      with <label>" when OIDC is on.
    - `POST /password` (form or JSON `{email, password, returnTo}`): 303 to `returnTo`, or to `/auth/change-password`
      when the flag is set. A failure re-renders the page with 401 and the R8 text; too many failures give 429 (R7).
    - `GET /oidc`: the provider redirect, as before.
    - `GET|POST /change-password`: fields `current`, `next` and `confirm`. Success clears the flag and sends the
      browser to `returnTo`.
  - The `Auth` interface gains `oidcLabel: string | null` (the issuer host, or null when OIDC is off), for the sign-in
    page and `/api/me`.
- OIDC sign-in order: first `findUserBySubject(iss, sub)`, then (only when `email_verified === true`)
  `findUserByEmail(email)`. The account found that way is used and keeps its local issuer. Otherwise a new account is
  created as today, with `email: null` when the e-mail is taken (R4). New accounts get `kind: 'member'`.

- [x] **Step 1: Write the failing tests.**
  - The hash looks like an argon2id hash (`$argon2id$`); `verifyPassword` is true for the right password and false for
    a wrong one or `undefined`.
  - The limiter: the 10th `fail` within 15 minutes leaves `check` ok, the 11th check is refused with `retryInMin`
    between 1 and 15. A different e-mail from the same address is also refused once the address has ten failures.
    `succeed` clears the e-mail's count. Time advanced by 15 minutes lets it through.
  - Routes, on a real server over `bun test`:
    - A right password gives a 303 and a `sab_session` cookie, and that cookie gets 200 from `/api/me`.
    - A wrong password, an unknown e-mail and an OIDC-only account each give 401 with exactly
      `E-mail or password is wrong.`
    - A disabled account with the right password gets the DISABLED page and no cookie.
    - `returnTo=//evil.test` lands on `/`.
    - After 10 failures, the 11th attempt gets 429 even with the right password.
    - `mustChangePassword` sends the browser to `/auth/change-password`, and `/api/me` under that session returns 403
      `password change required` until the password is changed.
  - OIDC through the fake provider:
    - A verified e-mail equal to a local account (in another case) signs into that account's id.
    - An unverified one creates a new account with `email: null` (Review Focus 5).
- [x] **Step 2: Run them and see them fail.**
- [x] **Step 3: Implement.** The 403 for a flagged session sits in the `/api/*` and `/mcp` auth middleware in
  `src/server/app.ts`, next to the existing 401. Token principals are exempt.
- [x] **Step 4: Run the tests and see them pass.**
- [x] **Step 5: Commit.** `✨ feat(auth): password sign-in with rate limit and forced change`

### Task 3: Managing accounts

**Files:**
- Modify: `src/server/auth/admin-routes.ts` (create, reset password, kind), and the `/api/me` route in
  `src/server/app.ts:185`
- Modify: `src/client/settings/Users.tsx:197` (create-user form, reset-password action, kind column);
  `src/client/settings/Account.tsx:136` (`AccountBadge` gets "Change password")
- Create: `src/client/settings/ChangePassword.tsx` (dialog)
- Modify: `src/client/api.ts:70` (`Me` per R13; `createUser`, `resetPassword`, `setKind`, `changePassword`)
- Test: the admin-routes `bun test` suite, `src/client/settings/Users.test.tsx` (if present; otherwise covered by
  Task 8's e2e), and a route walk for Review Focus 1

**Interfaces:**
- Consumes: Task 1 (`setPassword`, `setKind`, `publicUser`, `passwordProblem`), Task 2 (`hashPassword`,
  `verifyPassword`).
- Produces (all SUPERADMIN only, as the existing admin routes):
  - `POST /api/admin/users { email, name, password, kind }` gives 201 `publicUser`. A bad password gives 400 with the
    `passwordProblem` text; a taken e-mail gives 409 `e-mail already in use`. The account is local, with
    `mustChangePassword: true`.
  - `POST /api/admin/users/:id/password { password }` gives 204. It sets the flag and ends the user's sessions (R14).
  - `PATCH /api/admin/users/:id` also takes `kind`. Making a superadmin a viewer gives 409
    `an organisation admin can't be a viewer`.
  - `POST /api/me/password { current, next }` gives 204. A wrong `current` gives 403 `current password is wrong`, and
    the request counts against the limiter. Other sessions end (R14).
  - Client UI copy:
    - Users screen: "New user" (fields E-mail, Name, Initial password, Kind: Member/Viewer), "Reset password",
      a "Kind" column, and the existing SUPERADMIN toggle relabelled "Organisation admin".
    - Account badge: "Change password".

- [x] **Step 1: Write the failing tests.** Cover each route's success and refusals above, and the walk over every
  user-returning route asserting no `passwordHash` key (Review Focus 1). Also: `Ann@Example.test` is refused when
  `ann@example.test` exists (Review Focus 2), and changing your own password keeps the calling session alive but ends a
  second one.
- [x] **Step 2: Run them and see them fail.**
- [x] **Step 3: Implement** the routes, then the client screens.
- [x] **Step 4: Run the tests and see them pass.** Run `bun run typecheck` and `bun run lint` too.
- [x] **Step 5: Commit.** `✨ feat(accounts): create users, reset and change passwords, viewer kind`

### Task 4: Sign-in always on: the server

**Files:**
- Modify: `src/server/config.ts` (R11, R12 input), `src/server/main.ts:36` (always `createAuth`, bootstrap)
- Create: `src/server/auth/bootstrap.ts`
- Modify: `src/server/app.ts` (remove the `if (auth)` around the middleware at l.113–127, `toActor` fallback in
  `requestActor`, `ANONYMOUS`, the `guard` skip at l.160, the SSE `if (principal && auth)` at l.435)
- Modify: `src/server/auth/authorize.ts:111,125,129,165` (no `!principal` allowances)
- Modify: `src/server/live/hub.ts:222-262,311,645,678` (session always required; `hello` no longer sets the actor; null
  Origin refused)
- Modify: `src/server/mcp.ts:110,116`, `src/server/mcp/args.ts:35`, `src/server/mcp/schema.ts` (only the token tool
  set; `on_behalf_of` gone)
- Modify: every server unit and `bun test` suite that ran without auth (they sign in through a helper)
- Test: `src/server/config.test.ts`, `src/server/auth/bootstrap.test.ts`, the existing app/hub/mcp suites

**Interfaces:**
- Consumes: Task 1 and Task 2.
- Produces:
  - `ServerConfig` loses `auth`, and `oidc?` is set from env alone.
  - `bootstrapAdmin(store, opts: { admin?: string; password?: string; oidc: boolean; print: (line: string) => void }):
    Promise<void>`, per R12. It throws the R12 message when nobody can sign in.
  - `startupLine` prints `(sign-in: password)` or `(sign-in: password + OIDC <host>)`.
  - Test helper `signedInApp(opts?)` in `src/server/testing/auth.ts`, which returns `{ app, cookie, token, user }`.
    Server suites use it instead of the no-login app.

- [x] **Step 1: Write the failing tests.**
  - Config:
    - `--auth none` and `--auth oidc` both fail with the R11 text.
    - Two of three OIDC variables fail, naming the missing one.
    - `--host 0.0.0.0` without an https `--public-url` fails.
  - Bootstrap:
    - Creates an admin with the env password and no flag.
    - Prints exactly one line with a generated 20-character password and sets the flag.
    - Promotes an existing account matched by e-mail in another case.
    - Does nothing when a superadmin exists.
    - Throws on an empty store without `--admin` or OIDC.
  - REST without a cookie or token gets 401 on `/api/boards`.
  - A socket upgrade without a session is refused.
  - A body `actor: { kind:'person', personId:'p-x' }` sent with a session is logged as the session's user.
  - MCP `tools/list` without a token gets 401.
- [x] **Step 2: Run them and see them fail.**
- [x] **Step 3: Implement.** Then move every server suite onto `signedInApp`. Where a suite asserted a body-given
  actor, it now asserts the principal's actor, or uses a token for agent actors (`tokenActor`).
- [x] **Step 4: Run them and see them pass.** Run `bun run test` in full and `bun run typecheck`. Playwright is
  expected to be red from here until Task 8; say so in the ledger.
- [x] **Step 5: Commit.** `✨ feat(auth)!: sign-in always on; --auth and the no-login paths removed`

### Task 5: Sign-in always on: the client

**Files:**
- Delete: `src/client/IdentityPicker.tsx`, and `src/client/identity.ts` (move whatever the canvas still needs, the
  current person id, onto the session's `me.user.id`)
- Modify: `src/client/session.tsx` (no `NO_LOGIN`; the gate waits for `/api/me`, and the 401 redirect stays)
- Modify the `auth` branches the survey found:
  - `CanvasPicker.tsx:30,52,53`
  - `canvas/roles.ts:86,87,108`
  - `canvas/useBoardWrites.ts:99`
  - `canvas/BoardToolbar.tsx:344` (always `AccountBadge`)
  - `canvas/ViewPicker.tsx:584`: personal views always go to the server, and the `sab.views.<canvasId>` localStorage
    path goes. Import an existing localStorage list once into `my-views` on first load, then clear it.
  - `settings/BoardSettings.tsx:703`
  - `canvas/CanvasView.tsx:201,268,1856`
  - `settings/Account.tsx:140`
- Test: the affected Vitest suites. There is no e2e yet (Task 8).

**Interfaces:**
- Consumes: R13's `Me`.
- Produces: `useMe(): Me`, which is never null inside `SessionGate`. Components read `me.user.id` as the acting
  person.

- [x] **Step 1: Write the failing tests.**
  - A `roles.ts` test: with `me.user.superadmin` false and no group, a board reads as `viewer`. There is no
    `auth: 'none'` fallthrough.
  - A `ViewPicker` test: a localStorage list `sab.views.c1` is posted once to `my-views` and the key is removed.
- [x] **Step 2: Run them and see them fail.**
- [x] **Step 3: Implement.** Then delete the dead files. Afterwards `grep -rn "auth === 'none'\|NO_LOGIN\|IdentityPicker\|sab.person" src`
  must print nothing.
- [x] **Step 4: Run them and see them pass.** Run `bun run test`, `bun run typecheck` and `bun run lint`.
- [x] **Step 5: Commit.** `♻️ refactor(client): one signed-in session; identity picker removed`

### Task 6: The Meridian Freight seed

**Files:**
- Create: `src/server/seed/org.ts` (`seedOrg`), `src/server/seed/meridian.ts` (the content as data), and
  `src/server/seed/clock.ts`
- Modify: `scripts/seed-demo.ts` (`--org` flag; refused when the store has accounts:
  `this store already has accounts; --org seeds an empty one`)
- Modify: `package.json` `dev` (R18: seed first when the data dir has no accounts, through a small
  `scripts/dev-seed.ts`)
- Test: `src/server/seed/org.buntest.ts`

**Interfaces:**
- Consumes: Task 1 (`hashPassword` from Task 2, `putUser`), `createToken`, `store.apply`, the canvas apply,
  `seedDemo`'s board helpers where useful.
- Produces:
  - `seedOrg(storeFactory: (now: () => string) => Promise<BoardStore>): Promise<{ adminToken: string }>`. It opens the
    store with the seed clock and writes everything in Global Constraints.
  - `seedClock(end = SEED_NOW)`, which returns `{ now(): string; at(daysAgo: number, hh: number): void }`. Each step
    advances the clock by a minute from the last `at`.
  - `MERIDIAN` (the static content), and `SEED_PASSWORD = 'meridian-2027!'`.
- Content follows spec §2.4 "Test seed" exactly:
  - Areas, boards, lanes with a value card each, and columns as in the board table.
  - 10–16 cards per board, every status present, a few done, some value cards achieved.
  - Relations of all three types.
  - Active cross-board links between all four areas, one pending link into `network-fleet` and one rejected link.
  - The three-board blocked chain: "Decide telematics vendor" (Blocked) → "Real-time tracking events" → "Live tracking
    in the portal".
  - Clones of "Single customer identity" on `customer-experience` and `partner-ecosystem`, and one placeholder clone
    whose source was deleted.
  - The story map `customer-experience-map`, with some columns released.
  - One card moved between boards (delete and re-create with a note until phase 5's move command exists; say so in a
    code comment).
  - Changes by several people and by Dana's "Planning agent" (agent actor `onBehalfOf: 'u-dana'`).
- Interim roles (R1/R15):
  - One group per board-admin set: `g-ann` (Ann ADMIN; owns `customer-experience`, `partner-ecosystem` and the map),
    `g-bob` (Bob ADMIN, Carol EDITOR; owns `network-fleet`), `g-dana` (Dana ADMIN; `data-platform`) and `g-erik` (Erik
    ADMIN; `finance-risk`).
  - Everyone gets canvas VIEWER on `obeya` and `sandbox` through the access list.

- [x] **Step 1: Write the failing test.**
  - On an empty `file:` store, `seedOrg` gives:
    - 9 users with the ids above, and `viewer@example.test` of kind viewer;
    - 2 canvases, 4 areas, 5 boards plus the map, and 60–80 cards in all;
    - every default status present.
  - The board logs have entries by at least 5 distinct actors, including an agent.
  - All timestamps lie between `SEED_NOW − 42 days` and `SEED_NOW`.
  - `effectiveRole(carol, …, network-fleet)` is `editor`, and `effectiveRole(frank, …, network-fleet)` is `viewer`.
  - Running it twice on the same store throws the refusal.
  - Two runs on two empty stores produce identical boards: same ids and same change timestamps.
- [x] **Step 2: Run it and see it fail.**
- [x] **Step 3: Implement.**
- [x] **Step 4: Run it and see it pass.** Also start `bun run dev` on an empty data dir and sign in as Ann.
- [x] **Step 5: Commit.** `✨ feat(seed): Meridian Freight organisation seed with back-dated history`

### Task 7: E2E sign-in infrastructure

**Files:**
- Create: `e2e/auth.setup.ts`, and `e2e/auth.ts` (`ROLES`, `storageStateFor(role)`, `tokenFor(role)`,
  `authHeaders(role)`)
- Modify: `playwright.config.ts`:
  - a `setup` project;
  - `chromium`, `access`, `recovery` and `card-types-removed` depend on it, with `use.storageState` set to the admin
    state;
  - the webServer commands run `seed-demo.ts --org` (R18).
- Modify: `e2e/access-server.ts`, `e2e/recovery-server.ts` and `e2e/card-types-server.ts` (seed the org on their
  stores; the access server keeps the fake OIDC provider and `--admin admin@example.com`)
- Modify: `e2e/helpers.ts`:
  - `command`/`canvasCommand` send agent actors with `authHeaders('admin')`;
  - `seedBoard`/`seedCanvas` no longer add `p-dylan`;
  - `identify`/`identifyAs` are removed;
  - `dylan` is replaced by `admin: Actor = { kind:'person', personId:'u-admin' }`.
- Modify: `scripts/simulate-lib.ts` and `scripts/simulate.ts` (R17)
- Modify: `.gitignore` (`e2e/.auth/`)
- Test: `e2e/sign-in.spec.ts` (new, on chromium)

**Interfaces:**
- Consumes: Tasks 2, 4 and 6.
- Produces:
  - `type E2eRole = 'admin' | 'member' | 'viewer'` (member = `ann`, viewer = `viewer`).
  - The state file `e2e/.auth/<role>.json` and the token file `e2e/.auth/<role>.token`.
  - `startCrowd({ base, boardId, users, email?, password? })` signs in as before but with real sessions.

- [x] **Step 1: Write `e2e/sign-in.spec.ts`.** This spec must not use the saved state.
  - Opening `/` without a cookie shows the sign-in page.
  - A wrong password shows `E-mail or password is wrong.`
  - Ann's password lands on the canvas picker, and the account badge shows "Ann Visser".
  - "Change password" from the badge works.
  - The viewer sees a board without any write control.
  - Ten wrong passwords then show the 429 text.
- [x] **Step 2: Run it and see it fail.**
  `E2E_PORT_OFFSET=500 bunx playwright test e2e/sign-in.spec.ts --project=chromium`
- [x] **Step 3: Implement** the setup project, the servers, the helpers and simulate.
- [x] **Step 4: Run it and see it pass.** Also run `bun run simulate` against `bun run dev` with 5 users, and check
  that presence shows 5 people.
- [x] **Step 5: Commit.** `✅ test(e2e): sign-in setup project, signed-in servers and helpers`

### Task 8: Move every spec and demo to signed in

**Files:**
- Modify: the 31 chromium specs (listed in the ledger), `e2e/shared-text-recovery.spec.ts`,
  `e2e/card-types-removed.spec.ts`, and the `login off` describes in `e2e/views.spec.ts:587` and
  `e2e/links.spec.ts:641`
- Modify: `e2e/demo/areas.demo.ts`, `canvas-boards.demo.ts` and `groups.demo.ts`
- Modify: `e2e/performance-helpers.ts`

**Interfaces:**
- Consumes: Task 7's helpers.
- How each kind of change is handled:
  - A spec that tested the identity picker or a no-login behaviour: delete the test and note it in the ledger.
  - A spec that asserted `p-dylan` as an actor or person: assert `u-admin` / "Org Admin".
  - The `login off` describes: delete them, since their behaviour no longer exists. Moving personal views from
    localStorage is covered by Task 5's unit test.
  - Spec intent never changes except for these.

- [x] **Step 1: Migrate the specs in batches of about 8.** Run each batch with
  `E2E_PORT_OFFSET=500 bunx playwright test <files> --project=chromium` until it is green. Record each batch in the
  ledger.
- [x] **Step 2: Run the whole suite.** `E2E_PORT_OFFSET=500 bun run e2e` must give 0 failures (apart from the known
  crowd flake, #38, which is reported and not retried).
- [x] **Step 3: Run the production performance check signed in.** Serve `bun run build` from the API, then run
  `E2E_BASE_URL=… E2E_REACT_TRACKS=on bunx playwright test e2e/performance*.spec.ts --project=chromium`. Record the
  worst p95 against the 33.3 ms from phase 2.
- [x] **Step 4: Check the three demos run.** `bun run demo areas`, `canvas-boards` and `groups`.
- [x] **Step 5: Commit.** `✅ test(e2e): every spec and demo signed in`

### Task 9: Docs, demo and gate

**Files:**
- Modify:
  - `CLAUDE.md`: the status paragraph for 3a; the commands no longer mention `--auth`; `--admin` with
    `SMARTCARDS_ADMIN_PASSWORD`; `seed --org`.
  - `README.md` (if it documents `--auth`).
  - `docs/superpowers/specs/2026-11-10-user-review-design.md`: an "As built in UR3a" note under §2.4 listing
    R1–R18.
  - The roadmap: tick the 3a boxes.
- Create: `e2e/demo/sign-in.demo.ts`, a walkthrough of about 60 s at 1440×1080:
  - sign in as Ann and see the Obeya canvas;
  - sign out, then sign in as the viewer and see no write controls;
  - the admin creates a user, and that user is made to change the initial password.

- [x] **Step 1: Write the docs and the demo.** Record it with `bun run demo sign-in`.
- [x] **Step 2: Run the full gate.**
  - `bun install --frozen-lockfile`, `bun run lint`, `bun run typecheck`.
  - `bun run test`, with `TEST_POSTGRES_URL` set.
  - `bun run build`.
  - `E2E_PORT_OFFSET=500 bun run e2e`.
  - All of it green.
- [x] **Step 3: Commit.** `📝 docs: phase 3a as built, sign-in demo`
