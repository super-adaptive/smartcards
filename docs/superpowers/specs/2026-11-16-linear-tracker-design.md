# Linear as an issue tracker provider (#53)

Builds on the issue-trackers design (`2026-11-14-issue-trackers-design.md`, T1–T3), which put Linear next after GitHub
(its D2). A board connects to a Linear team, optionally one project, the way it connects to a GitHub repository: import
issues as cards, export cards as issues, sync one way or both ways, and re-runs that never duplicate. Written at pickup
on 2026-11-16 and built unattended; the decisions below were taken without the owner.

## What changes in the tracker model

- **State is a string.** `IssueState` (`src/shared/trackers.ts`) was `'open' | 'closed'`; it is now the provider's own
  state name. GitHub keeps `"open"` and `"closed"`, Linear uses its workflow state names (`"In Progress"`). Names are
  compared without regard to case (`sameState`). Every state also has a coarse **role** (`StateRole`, open or closed):
  `TrackerIssue.stateRole`, the import filter (`query.state` stays `"open"`, `"closed"` or `"all"`, by role) and the
  fallback status of an issue no mapping row reads (closed role: the board's done status).
- **Adapters list their states.** `TrackerAdapter.states(at)` answers `{ name, role }[]`: GitHub its fixed two, Linear
  the team's workflow states in Linear's order. A mapping row is `{ statusId, state, label? }` with `state` any listed
  name; the server checks the rows against the list when a connection is saved and refuses an unknown one with 400,
  naming the target's states, and stores each name as the tracker spells it. `label` stays for GitHub, where labels tell
  statuses of one state apart.
- **Ownership is the adapter's.** `TrackerAdapter.owns(target, key)` replaces the `"<target>#"` prefix test in the
  service; the sync lock, which also runs in the browser, reads the same rule from `ownsIssueKey` in
  `src/shared/trackers.ts` (GitHub `owner/repo#n`, Linear `TEAM-n`).
- **An unmapped status exports by its role.** A card whose status has no row exports the role word (`"open"` or
  `"closed"`) as its draft state; an adapter reads it as any state of that role, keeping the issue's own when it already
  has that role (Linear: else the team's first `unstarted`, `backlog`, `triage` or `started` state, or the first
  `completed` one). GitHub reads the role word as its state, as before.

## The Linear adapter

`src/server/trackers/linear.ts`, beside `github.ts` and on its pattern: GraphQL over an injected `fetch`, the endpoint
from server configuration (`SMARTCARDS_LINEAR_API_URL`, default `https://api.linear.app/graphql`, checked like the
GitHub URL in `src/server/config.ts`), a personal API key as the secret (sent as the `Authorization` header as it is).

- **Target:** a team key (`MEM`, letters and digits, up to 10), optionally with a project by name: `MEM/Roadmap`. The
  team is found by key, the project by name (without regard to case) among the team's projects.
- **Keys and links:** the issue's identifier (`MEM-482`) is the key, its URL the card's link. The card's front mark is
  the identifier itself.
- **list:** the team's issues (the project's only, when one is set), newest first, paged 50 at a time up to 200,
  filtered by role (state types) and labels on Linear and checked again on our side. The closed role is the
  `completed`, `canceled` and `duplicate` types, the open role `triage`, `backlog`, `unstarted` and `started`.
- **states:** the team's workflow states as Linear's settings order them: by type in the order above, then by position
  within a type.
- **create / update:** title, description (with the hidden card marker, as on GitHub), the workflow state, labels and
  the assignee. Labels are matched by name among the team's and the workspace's labels; a missing one is made on the
  team. An update keeps the issue's labels the mapping doesn't manage. An update first reads the issue by its
  identifier and refuses one of another team.
- **version:** `updatedAt` (ISO), which two-way's later-wins compares.
- **Errors:** `TrackerError` kinds with our own short messages, never the key, a response body or a GraphQL error
  message: HTTP 401/403 and `AUTHENTICATION_ERROR`/`FORBIDDEN` are `auth`, 429 and `RATELIMITED` `rate_limited`, a "not
  found" error (Linear: HTTP 200, `INPUT_ERROR`, "Entity not found: Issue"), an unknown team or project `not_found`,
  5xx and an unreachable endpoint `unavailable`, anything else `invalid`.
- **Per run:** the team (id, states, labels, project) is read once per connection object, which the service reads once
  per run, so a run makes one team call however many cards it exports.

Registered in `src/server/main.ts` next to GitHub; `PROVIDERS` in `src/shared/trackers.ts` has `linear` (label
"Linear", targets of kind team, listed states).

## Server and client

- `POST /api/boards/:id/tracker/states { provider, target, secret? }` answers the target's states, for the Tracker tab.
  A board admin's (it may use a secret): with the secret given, or the stored one for the same provider and target only
  (the rule a save follows). A tracker failure answers 502 with our message; so does a save whose state check fails at
  the tracker.
- **Tracker tab:** the provider drives the form. GitHub: Repository, Token, and per status Open/Closed plus an optional
  label. Linear: Team, Project (optional), API key, "Load workflow states", and per status a choice of the team's
  states (a saved connection loads them by itself for the board admin); people rows ask for e-mail addresses.
- **MCP:** `set_tracker_connection` describes both providers' targets, secrets and state values; no new tool.
- Import, export, one-way and two-way sync run through the existing service and runner; nothing provider-specific sits
  outside the adapter, the configuration, the registry, the provider table and the form.

## Decisions taken without the owner

1. **State is the provider's name, with a role beside it (D1).** Revises the tracker design's D1. Cost if wrong: a
   provider with states that are not names (ids only) would need a display name and an id per state.
2. **Import filter by role (D2).** `query.state` keeps `"open"`, `"closed"`, `"all"`, read as roles, so the REST, MCP
   and form contracts stay as they were. Importing one workflow state alone is not offered.
3. **Ownership by key prefix (D3).** A Linear connection owns every issue of its team, also outside its project: keys
   don't say the project, and an issue moved out of the project stays the same issue. Cost if wrong: a card linked to
   an issue that left the project keeps syncing with it.
4. **People by e-mail (D4).** The mapping's `login` is the Linear user's e-mail address; an address Linear doesn't know
   leaves the issue's assignee alone. Linear has one assignee: the first mapped person is sent.
5. **Missing labels are made (D5).** A type label the mapping names but the team lacks is made on the team, as GitHub
   makes labels on use.
6. **States checked on save (D6).** Saving a mapping with status rows asks the tracker for its states (for GitHub
   without a call); a tracker failure then answers 502 and nothing is saved.
7. **Stored GitHub data loads unchanged (D7).** Stored rows already hold `"open"`/`"closed"`, which are GitHub's listed
   state names; parsing accepts any non-empty name now, and nothing is rewritten or migrated.
8. **The marker stays an HTML comment (D8).** As on GitHub. Linear keeps it in the description as sent (verified on
   2026-11-16), so adoption by the marker works for Linear too.

## Testing

- `src/server/trackers/fakeLinear.ts`: a fake Linear answering the adapter's GraphQL operations by name and variables
  over an in-memory `FakeTracker` with team keys; it does not parse GraphQL, so it checks what the adapter sends and
  reads, not the query text against Linear's schema. Since the check against Linear it answers as Linear was seen to:
  its error statuses and codes, newest first, a Duplicate state, positions that order states only within a type, some
  of Linear's Markdown rewrites (`linearMarkdown`), and an update that changes nothing keeping `updatedAt`.
- `src/server/trackers/linear.live.test.ts`: the adapter and the service against the real API, opt-in (skipped unless
  `LINEAR_API_KEY` and `LINEAR_TEAM` are set; see "Verified against Linear" below).
- `src/server/trackers/linear.test.ts`: the adapter (targets, ownership, states, paging, filters, create and update,
  labels, assignees, errors without the key or a body, the configured URL only, one team read per run) and the service
  over REST (states route and its access, the state check, import and re-run, export to a project and adoption by the
  marker, sync in and out, two-way with a reversible mapping and the refusal of an irreversible one naming the states,
  errors as our messages).
- `src/server/mcp.trackers.test.ts` (a Linear connection and import over MCP), `src/shared/trackers.test.ts`,
  `src/shared/trackers.twoWay.test.ts`, `src/client/settings/TrackerSection.test.tsx`, `src/server/config.test.ts`.
- e2e: `e2e/fake-linear.ts` (port 4039 + offset, started by `playwright.config.ts`, which points
  `SMARTCARDS_LINEAR_API_URL` at it) and two Linear tests in `e2e/trackers.spec.ts`.

## As built (2026-11-16)

As above. Files: `src/shared/trackers.ts` (string state, roles, `providerForm`, `ownsIssueKey`, `issueRef`),
`src/server/trackers/api.ts` (`states`, `owns`, `stateRole`, `stateMatches`), `github.ts`, `fake.ts`, `plan.ts`,
`twoWay.ts`, `service.ts` (`states`, the state check), `routes.ts`, `linear.ts`, `fakeLinear.ts`, `src/server/config.ts`,
`src/server/main.ts`, `src/server/mcp/trackerTools.ts`, `src/client/api.ts`, `src/client/settings/TrackerSection.tsx`,
`e2e/fake-linear.ts`, `e2e/fake-linear-token.ts`, `playwright.config.ts`.

Known limits:

- ~~Not verified against Linear.~~ Verified on 2026-11-16: see "Verified against Linear (2026-11-16)" below.
- The e2e Linear tests passed at the wave 4 merge; the fake's changes from the check (Duplicate among the states in
  `e2e/trackers.spec.ts`) have not been through e2e yet (the owner runs e2e at wave ends).
- An OAuth token (which Linear wants as `Bearer …`) is not supported; a personal API key is. A key pasted with "Bearer "
  in front is refused by Linear as bad input, which reads as "Linear refused the request".
- Linear rewrites the Markdown it is sent into its own spelling (below). A sync out compares by version and hashes, so it
  pushes a card once; a **two-way** run that pushed a board value Linear respells takes Linear's spelling back onto the
  card on the next run (one change to the card's description by the tracker's agent), then settles.
- An import or a sync reads the 200 newest issues of the team (or project); a card linked to an older issue is not
  settled by a sync in or two-way run ("not in the tracker's listing"), as on GitHub.
- Labels: the team's first 250 and the workspace's first 250 are read, without paging. Label groups (a parent label
  whose children exclude each other) are not told apart: a mapping naming a group, or two labels of one group, is not
  supported (not tried against Linear).
- Linear webhooks (#45), cycles, estimates, sub-issues and comments are out of scope.

## Verified against Linear (2026-11-16)

One check, approved by the owner, against a team in the owner's real Linear workspace
(eight workflow states including a Duplicate state and a custom backlog state at position 1914), with the owner's
personal API key, kept in a file outside the repository and never printed. First the queries by hand (a scratch Bun
script outside the repository), then `src/server/trackers/linear.live.test.ts` through the adapter and the service on a
temporary `file:` store: 9 tests, all passing after the fixes below. Its own `fetch` refused to update or archive any
issue the run had not made, so the team's existing issues were only read. Sixteen throwaway issues and the
labels `sa-verify` and `sa-live-…` were made; at the end every one of those issues was set to Canceled and archived and
the labels were deleted. No other issue was changed.

- **Auth header.** The key goes bare in `Authorization` (200). As `Bearer <key>` Linear answers 400 `INPUT_ERROR` ("It
  looks like you're trying to use an API key as a Bearer token"). A wrong or empty key: HTTP 401 with
  `AUTHENTICATION_ERROR`, our `auth` ("Linear refused the API key"). Passed.
- **Unknown team, project and issue.** `teams(filter: { key: { eq } })` is case-sensitive (the adapter uppercases the
  key) and answers no nodes for an unknown key: `not_found`. An unknown project name: `not_found`. `issue(id:
  "MEM-99999999")`: HTTP 200, `data: null`, `INPUT_ERROR` "Entity not found: Issue": `not_found`. `issue(id:)` takes an
  identifier. Passed.
- **Rate limit.** Not reached. Responses carry `x-ratelimit-requests-limit: 2500` and a complexity budget of 3,000,000
  (both per hour); every query the adapter sends is far under the per-query maximum of 10,000 (a query over it answers
  400 `INPUT_ERROR` "Query too complex"). The `RATELIMITED` code and HTTP 429 stay mapped as before; not observed.
- **Queries.** The team query with states, team labels and workspace labels (`issueLabels(filter: { team: { null:
  true } })`), the project lookup (`eqIgnoreCase`: "mvp" found "MVP"), the user lookup by e-mail (an unknown address
  gives no nodes; the owner's address in upper case found the owner), and `issues(filter, orderBy: createdAt)` with the
  team, project, state-type and label filters and cursor paging: all valid against Linear's schema. Passed.
- **Found: Duplicate is a state type.** Linear has a sixth state type, `duplicate`, which the adapter read as open: a
  duplicate issue was left out of a closed import and came in as open. **Fixed:** it is closed.
- **Found: positions order states only within a type.** By position the team's states read Backlog, Todo, In Progress,
  Done, Canceled, Duplicate, In Review (1002), READY (1914). **Fixed:** states are ordered by type, then position, as
  Linear's settings show them.
- **Newest first.** `orderBy: createdAt` answers newest first, so an import or a sync past 200 leaves the oldest out.
  Now in the design and the fake.
- **Create and update.** An issue made with a state, a label made on use on the team (`issueLabelCreate`), the assignee
  by e-mail and the marker; then closed (the first completed state), unassigned, and opened again (the first unstarted
  state); unmanaged labels kept. An update that changes nothing leaves `updatedAt` as it was. Passed.
- **The marker.** `<!-- smartcards:card … -->` comes back unchanged, alone or after text, after a re-read and after
  an update; adoption by the marker works (an export whose link was cleared updated the same issue). Passed.
- **Found: Linear rewrites Markdown.** Linear keeps a description in its own document model and answers it in its own
  spelling: `__x__` and `_x_` become `**x**` and `*x*`, `-` and `+` bullets `*`, `1)` `1.`, Setext and closed ATX
  headings plain `#`, `***` and `___` `---`, table rules `| -- |`, indented and `~~~` code a backtick fence, bare and
  angle links `[url](<url>)`, link titles are dropped, `[x]` becomes `[X]`, `:smile:` an emoji, a backslash hard break,
  runs of blank lines and trailing spaces go, CRLF becomes LF, and the ends are trimmed; an external image is copied to
  Linear's own upload host. A sync out compared the card's text with the issue's, so a card with any such Markdown was
  pushed again on every run, and each push wrote a link step to the board's log. **Fixed** in the service, for every
  provider: a sync out skips a linked card whose issue still has the version this board's last push left and whose
  values hash as they did then (every export now records them in `external.base`). The fake makes some of these
  rewrites (`linearMarkdown`).
- **Through the service** (`linear.live.test.ts`): the states route; import with a label filter (2 new, then 2
  unchanged); export of a new card (marker in the issue), then adoption by the marker after the link was cleared (no
  second issue); one-way sync out of a card with Markdown (pushed once, two more runs sent nothing, a move to Done sent
  once); one-way sync in (an issue renamed and closed on Linear reached its card; a board edit of its title got 403);
  two-way (a new card became an issue, a Linear title edit and a board description edit crossed in one run, Linear's
  spelling came back onto the card in the next, and two more runs wrote nothing on either side). Passed after the fixes;
  without the sync-out fix the sync-out case fails against Linear.

To run it again: `LINEAR_API_KEY=… LINEAR_TEAM=… bunx vitest run src/server/trackers/linear.live.test.ts` (the key in
the environment only). Each run makes six issues and one label in the team, and archives and deletes them at the
end.
