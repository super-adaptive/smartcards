# Stage 3: real-time collaboration

Extends `2026-10-28-smartcards-design.md`, which stays the source of truth for board behaviour. Storage and access
stay as described in `2026-10-31-stage-2-backends-and-access-design.md`.

Marked **(call)** = decided by the designer, not by the owner. Check these while reading.

## 1. Intent

Today one person drives and everyone else watches a shared screen. The owner wants about 20 signed-in people on one board
at the same moment, each scrolling, panning and zooming on their own, all seeing each other's pointers. People who open
the same card see each other's typing live, like Google Docs. Agents show up as a live presence too, not just as the
changes they leave behind.

A facilitator who wants to lead a meeting shares their own screen in Teams or Meet. The app never takes control of anyone
else's screen.

## 2. Goals, non-goals, anti-goals

**Goals**
- Live pointers for everyone on a board, moving smoothly.
- Live shared typing, with visible carets of other people, in a card's title and description.
- Presence: who is on the board, who has which card open, which agent is working on which card.
- Proven locally with simulated users. Deployment follows once it works.

**Non-goals**
- Following someone's view, or a facilitator controlling screens. The owner dropped this in favour of screen sharing.
- Any change to check-in mode. The walk already runs per browser: the session lives on the board, and others can join but
  aren't pulled in.
- Locking cards. The owner rejected it.
- Choosing a host or deploying. Host options stay open (section 8).
- More than one server process. One process remains the single writer.
- Live shared typing in notes or custom fields. Notes are separate entries and can't overwrite each other; custom fields
  stay last-write-wins. **(call)**
- Rich text. Title and description stay plain strings.
- Showing a card's live position while someone else drags it. It moves when they drop it. **(call)**

**Anti-goals**
- **Jumping pointers.** The owner named this as what would make them wince. A pointer that teleports is a failed feature,
  even if its position is correct.
- Typed text being lost, whether through a dropped connection, a server restart or an agent's write.
- A slower board. The 1,000-card budget in `e2e/performance.spec.ts` must still pass with 19 other pointers moving.
- A board that stops working when the live connection fails. Viewing and editing through REST and SSE don't depend on it.
- Any change to local use: `bun run dev` with no configuration keeps working, with no login.
- A dialog in any meeting interaction.

## 3. Architecture

Three parts are added beside what exists. REST, SSE, MCP, the store and the storage backends keep their jobs.

```
browser ── REST commands ──────────────► BoardStore ──► storage backend
   ▲  ◄──── SSE changes ─────────────────────┤
   │                                         │ card.update on a pause, like any writer
   └──── WebSocket ──► Collaboration room ───┘
          pointers, presence, shared text
agents ── REST / MCP ──► BoardStore, plus an agent presence update
```

**(call) A WebSocket beside SSE, not replacing it.** SSE already carries board changes with catch-up from `/changes`, and
keeping it means a failed socket only costs presence and shared typing. Replacing it would put the board's reliability at
stake for no gain to the owner.

**One room per board, in memory, on the one server process.** Nothing in a room is board data except text saved through
`store.apply`, so pointers and presence never reach the change log or the storage backends. A restart empties the rooms;
clients reconnect and refill them.

**Connections drop at any time.** Reconnecting is automatic and invisible on every host: laptops sleep, deploys restart
the server, and some hosts cut sockets after a time limit. After a reconnect, presence and text recover without the user
doing anything. Backoff doubles from 1 s to a 30 s maximum, with jitter.

### 3.1 Socket endpoint and security

`GET /api/boards/:id/live` upgrades to a WebSocket. It runs through `Bun.serve`'s `websocket` handler, so its tests run
under `bun test` (`*.buntest.ts`), as the storage suites do.

- **Host and Origin are both required to match on the upgrade.** The current guard checks Origin only for writes, and a
  browser sends cookies on a cross-site socket, so the upgrade needs its own check. A missing Origin is refused when login
  is on. **(call)**
- **Login on:** the session is authenticated on upgrade, and the connection is registered with `auth.connections.track`, so
  disabling a user closes their sockets, as it does their streams. Personal tokens aren't accepted: sockets are for
  browsers. Agents use REST and MCP. **(call)**
- **Session recheck:** with login on, every open socket's session is checked again each 60 s, so signing out or a session
  expiring closes the socket within that time. Three failed checks in a row close it as well.
- **Heartbeat (call):** a socket can look open with nothing getting through, and browser code never sees protocol pings. The
  client sends `{ t: 'ping' }` every 25 s and the server answers `{ t: 'pong' }`. With nothing back 20 s after a ping, so about
  45 s after the last message, the client closes the socket itself and reconnects, as after any drop. The backoff restarts only
  after a connection has stayed up for 5 s.
- **Login off:** the client's first message names its actor, with the same trust as REST's actor today.
- **Roles:** viewers receive everything, send pointers, and appear in presence, but text updates from them are refused. The
  role is read on every text update, so a demotion applies at once, as with REST. Viewers see live typing. **(call)**
- **Limits (call):** frames over 1 MB close the socket, sized to carry a full description at 3 bytes per character. Pointer messages over 30 per second are dropped. Title capped at
  500 characters and description at 100,000, enforced when saving and reported to the client as a save error in the editor.
  The numbers can be adjusted by the builder if the seeded data or the tests show they're wrong.
- A malformed frame closes that connection and nothing else.

Vite's dev proxy needs `ws: true` on `/api`.

## 4. Pointers

The owner's requirement is smooth movement. These are how it's met, **(call)** except where noted.

- **Sending:** each browser sends its pointer position at most every 66 ms (about 15 per second), only when it moved.
- **Anchored to the lane:** a position is a lane id plus an x and an offset within that lane, because each viewer folds lanes
  independently (`useLaneFolds`), so the same card can sit at different board coordinates for two people. Each viewer translates
  through their own `laneTops`, so a pointer points at the same card for everyone, whatever their zoom or folds. A pointer above
  or below all lanes uses the nearest lane with an offset outside it. The viewer's own panning and zooming carries it along with
  the board and never makes it jump, and someone else folding a lane doesn't move it. If the pointer is inside a lane this viewer
  has folded, it's clamped to that lane's compact header.
- **Relaying:** the room batches every 66 ms and sends one frame with all moved pointers, so traffic grows with the number
  of people rather than with its square. At 20 people that's about 15 frames per second to each browser.
- **Gliding:** each pointer is drawn about 100 ms in the past and interpolated between the two samples around that moment,
  so a pointer moves smoothly at the cost of a small delay. Past the newest sample it holds still. It never extrapolates,
  because extrapolation overshoots and then jumps back. **As built:** the clock offset between the sender and this browser is
  not a plain minimum over a window, which stair-steps and blanks under real jitter. It is slewed toward the newest estimate
  and kept from 2 s of samples, and the drawn position eases toward its target with a 40 ms time constant (`SMOOTH_MS`), at
  the price of up to about 40 ms more lag. A per-frame step of up to 30% of the gap is allowed on the first frame after one.
  **As built (#43):** a sample's time is when its sender read the position: the sender sends its own clock (`ts`) with
  each pointer message, the room turns it into server time (plus the fastest delivery it has seen from that sender) and
  sends it per pointer (`at`); the frame's time still lines up the clocks. A message held up on the way (a busy sender,
  server or connection) then keeps its moment instead of squeezing the path, which made a steady pointer speed up and
  slow down. A sample that arrives after the drawn moment has passed the newest one (a hold of up to 500 ms,
  `MAX_LAG_MS`) sets the drawn time back to where the pointer held, and it catches up 25% faster than the clock
  (`CATCH_UP`), time-based: so a stall is travelled a little fast for a while, never leapt. The price is up to 500 ms more
  lag after such a hold, gone again within two seconds. A sender without `ts` (an older client) keeps the frame's time.
- **Rejoining:** a pointer with no samples for over 1 s (`POINTER_GAP_MS`) and then seen over 200 board px away
  (`JUMP_DISTANCE`) doesn't animate to its next position. It fades out where it was and fades in at the new one. This covers
  reconnects, and teleports by anyone jumping across the board. A nearer hop after a pause eases like any late sample,
  otherwise every pause followed by a small move would blink the pointer. **As built.**
- **Idle:** a pointer with no movement for 5 s fades out, and returns on the next movement. Its owner stays listed as
  present. A pointer leaving the browser window sends a "gone" message and hides at once.
- **Drawing:** a separate layer above the canvas, one absolutely positioned element per person, moved by a single
  `requestAnimationFrame` loop that writes `transform` directly. No pointer movement goes through React state or React Flow,
  so it never re-renders a card. The loop reads the viewport from `rf.getViewport()` each frame and stops when no pointer is
  visible or moving.
- **Looks:** a constant on-screen size at every zoom level including Far, with the person's name beside it, in a colour
  derived from their id. It renders at Far too, as that's where people often are in a meeting. Pointers off-screen are
  skipped, with no edge indicators.
- **While a modal is open:** that person's pointer disappears from the board, and they show as present on the card instead.
- **One tab per person:** with several tabs, only the most recently active tab's pointer shows, and the person appears once
  in presence.

## 5. Presence

- **On the board:** a row of avatars in the toolbar, round for people and square for agents (the existing language). Hovering
  shows the name, plus what an agent reports it's doing. Past about 8 it collapses to "+N".
- **On a card:** small avatars on the card at Close and Mid zoom for whoever has it open or is working on it, and a marker
  at Far, drawn in `FarLayer` rather than as DOM, to keep Far free of card DOM.
- **In the modal:** avatars in the header of everyone else in this card.

### 5.1 Agents

Agents have no pointer. The owner wants them as a live presence, shown on the card they're working on and in the toolbar.

- **(call) Automatic:** any agent write marks that agent as working on the touched cards for 30 s. An agent that only writes
  therefore shows up with no changes at its end.
- **(call) Explicit:** a new MCP tool `set_presence` (board, card id or null, optional short description up to 80 characters)
  and a REST equivalent `POST /api/boards/:id/presence`. It lasts 60 s and can be renewed, so a long analysis shows before its
  first write. Editor role required, like any write. The description is plain text and rendered as text. It's never stored.
- Agent cards show the working state with a subtle pulse. It respects `prefers-reduced-motion`.

## 6. Shared typing

The title and description in the modal become shared text fields. Everything else in the modal stays as it is:
last-write-wins, showing other people's changes live through SSE.

**(call) Yjs and CodeMirror 6.** Yjs is the merge engine, and `y-codemirror.next` binds it to CodeMirror, which brings other
people's carets and per-person undo. A textarea has no way to draw someone else's caret. CodeMirror is loaded lazily with the
modal, so the canvas's first load isn't affected. It's configured as plain text, with the title's Enter committing focus as
today (no newlines).

### 6.1 A session per open card

**(call)** For each open card the server keeps one Yjs document per field, created when the first person opens the card and
seeded from its saved title and description. Each field has its own document because `y-codemirror.next` keeps one caret per
awareness. Clients never seed; they receive their state from the server, which is what prevents duplicated text. Each document
has a random id, the **epoch**.

The merge state lives only in memory. **Saved text stays a plain string in the board**, so the change log, the four storage
backends and `migrate-storage` don't change at all. The cost is that a session's merge history doesn't survive a restart,
which section 6.4 handles.

### 6.2 Saving

The room saves through `store.apply` with a normal `card.update` patch, so the server stays the only writer and every change
lands in the log with an actor. A save happens 2 s after typing pauses, at most 10 s after the first unsaved edit, when someone
leaves the card, and when the session closes. **(call)**

Everyone not in the card sees text change at those saves, through SSE, rather than per keystroke. That keeps 1,000-card
rendering unaffected.

- **Who gets the credit:** the entry's `actor` is whoever typed last. A new optional `coEditors?: Actor[]` on `ChangeEntry` lists
  anyone else who typed since the previous save. Entries are stored as JSON, so no backend migration is needed. **(call)**
- **Blank title:** not saved, since a card needs a title. The field shows a hint, and on session close the saved title returns,
  as the current field does on blur.
- **Newlines in a title:** a paste's newlines become spaces at save and in the document.
- **During a check-in:** nothing special; saves are tagged with the session like any entry.
- **Refused or failed save:** the document stays dirty, the save retries with backoff, and the editor shows a small inline
  "not saved yet" state rather than a dialog. On a blank or over-limit value it shows why.
- **Someone not on the roster (login off):** the store refuses them for good, and a hello is taken on trust, so a save first
  adds them to the roster, as the client adds someone. Otherwise one person's save would hold back everyone's text in the card.
  With login on, a save whose actor isn't a user is refused instead.

### 6.3 Writes from outside the session

An agent, REST call, or undo can change the title or description while a session is open. The room subscribes to the store and
merges such a change into the document as a server edit, so people see it appear:

- The server keeps `lastSaved` for each field. An outside change is any `card.update` touching the field that isn't its own save.
- A pure function `mergeOutsideEdit(base, ours, theirs)` is a three-way merge over word-level tokens (words, whitespace runs,
  punctuation). Changes to different parts apply independently, and an insertion at the edge of a replaced part is apart from
  it. Where both changed the same part, both survive: their text then ours, with one space between them if two non-whitespace
  characters would otherwise touch, in a title as in a description. Conflicts with only whitespace between them count
  as one, so a sentence each side rewrote comes out as theirs then ours, not word by word. A shared start and end of the two
  versions is kept once, cut on whole words only. If what remains of one has all its words in the other, in order, only the
  longer stays; words, not letters, so `t` and `the`, or `car` and `card`, are two words and both stay. If they share at least
  half of the shorter's words, in order, each shared word stays once with theirs then ours between; less alike than that, they
  are two rewrites and stay whole. The same insertion on both sides is the same wherever a diff happens to place it among
  repeated text, except that an insertion doesn't move into what the other side removed. **Nothing typed is lost:** a delete
  across someone's change may bring text back, never drop the change.
- A merged result reaches the shared text as separate edits, one per changed part, whole words at a time, not one range around
  them, so that typing elsewhere stays put and two clients applying the same result don't double what lies between the parts.
- **Past the limits:** a merge runs on the server's one thread, so one diff stops at 2,000 changed tokens or 5 million token
  comparisons. That side is then diffed by lines. If that stops too, everything between its shared start and end counts as one
  change. Any change of the other side inside such a range is a conflict, so both versions are kept and a passage can double;
  nothing is lost. Above 400,000 characters in any of the three texts no words are looked at: each side is the one range it
  changed, found in linear time, applied independently if they are apart and both kept whole if they overlap.
- The document is marked dirty afterwards, so the next save writes the merged result.
- A save already queued when an outside write lands can briefly overwrite it, but the merge above marks the document dirty and
  the next save restores it, so the board converges within one save.

`card.delete` closes the session. Everyone in the card sees the existing modal close, plus a short "deleted by …" toast.
`card.restore` needs no special handling: reopening starts a new session.

### 6.4 Reconnecting

- **Same epoch:** a client that reconnects to a session still alive does a normal Yjs sync. Offline edits merge.
- **Grace period (call):** a session with no one in it saves and then stays in memory for 60 s, so a brief drop for the last person
  in the card still merges normally.
- **Clean shutdown:** on SIGINT or SIGTERM the rooms save every dirty session before `store.close()`, so nothing acknowledged is
  at risk unless storage is failing. Each session gets three quick tries, 200 ms apart, then an error naming the card; what
  remains is left to the recovery below.
- **Different epoch** (session expired or server restarted): **(call) one known common ancestor, one merge.**
  - **The ancestor:** after each commit of a save, and each write from outside, the server tells everyone in the session on the
    socket: `text.saved` with the field and its text. The socket is ordered and every merged update has gone out before that, so a
    client hearing it has all of that text's history in its document. `held` is the last `text.saved` it heard, or what the
    session had saved when it joined (`saved` in `text.joined`, taken once its state is in). That makes `held` a true ancestor of
    its document. SSE plays no part in this: the board's text may be ahead, and says nothing about what the document holds.
  - **The merge:** the client keeps its old document and typing goes on there, none of it reaching the new session. It computes
    `offer = mergeOutsideEdit(held, the new session's text, its own text)`. A deletion saved meanwhile shows from `held` to the new
    text, its document didn't touch it, so it stays deleted. A word saved while it was away shows on the same side, and stays. Its
    own typed word shows from `held` to its text, and stays. A word in both, as its frame got saved before it heard so, is the same
    change on both sides and comes out once.
  - **The offer:** if that differs from the new session's text the client sends it in `text.recover`, per field. The server merges
    every offer with `mergeOutsideEdit(seed, current text, offer)`: there is no first client, no eligibility, and no flag, so what
    was acknowledged but unsaved arrives from whoever holds it, whichever order they return in. It refuses an offer that couldn't
    be saved, by itself or merged, and a viewer's. `text.recovered` answers each caller, after any change has gone out, and the
    client takes the session's document, adding only what it typed since offering. Refused, what it holds is applied as ordinary
    edits and shows its usual hint, and a message too large for one frame goes the same way. A viewer's answer says so and it
    brings nothing.
  - **Acks:** the server still acknowledges each write frame, per frame number since the join, as before. Refused frames count,
    without an Ack. After a refused frame the client's document may hold what the server doesn't, so the next accepted frame gets a
    SyncVector, and nothing for that field is acknowledged until a SyncUpdate answering it has merged everything. Recovery doesn't
    depend on Acks; only closing does, to tell whether the socket took what was typed.
  - **What remains:** a word two people hold at one spot, with so much around it differing that the two are less than half alike,
    can come back twice. A word being typed when the crash came can come back in two lengths (`char charlie`), as those are two
    words. A word removed and saved while someone's network was silently down can return from that person's document, which never
    heard of the save. All of these keep text; none lose it.
- **A socket that went silent:** the heartbeat (section 3.1) turns this into a drop within about 45 s. Closing the modal before
  that is covered by Acks: the client counts its update frames against them, and frames unconfirmed about 1.5 s after a close
  go to the board by the close rule below. A normal close confirms in time and adds nothing to the change log or undo.
- A small "Reconnecting…" indicator in the modal is the only visible sign, and typing continues in the meantime.
- **Closing the modal while disconnected:** by the same rule. A field without a session to reach, or with frames left unconfirmed, is sent through REST as a plain
  `card.update`. Every try reads the board and sends `mergeOutsideEdit(held, the board's text, the client's text)`, never a frozen
  copy; nothing if that equals the board. So a late try overwrites nothing saved meanwhile, a word the crash took isn't read as
  deleted by the board, and an open session merges it as an outside edit like any other. Tries double from 1 s to 30 s, a read
  taking over 15 s counts as a failed try, a deleted card ends it quietly, and a refusal (4xx) or 5 minutes without success shows a
  notice. **(call)** If the tab itself closes while offline, unconfirmed text is lost. Accepted. **(call)**
- **The board stream:** a browser retries a lost `EventSource` itself but gives up for good on an HTTP error, which is what a proxy
  answers during a restart. A stream it has closed is opened again, waiting 1 s doubling to 30 s with jitter, and catches up from
  `/changes` as on any reconnect.

### 6.5 When no socket is available

A card opened while the socket isn't connected opens in **solo mode (call)**, and so does one whose text hasn't arrived within
5 s (`LIVE_WAIT_MS`), whatever the cause: a chunk that won't load, a session that doesn't answer: today's plain fields, saving through REST on blur
(last-write-wins). This keeps editing working on a network that blocks WebSockets, as some corporate proxies do, and it reuses
fields that already exist and are tested. A socket arriving later doesn't switch an open modal; the next open is shared.
While the shared editor loads, the field is a stand-in that looks busy and can't take focus, and keys pressed meanwhile are
not buffered: replaying them could seed the shared text. **(call)** The editor's chunk (CodeMirror and Yjs) is kept out of
the first load and fetched when the browser is idle, so opening a card usually costs one round trip. **As built.** An outside change to the field in solo mode behaves as today. The modal shows a small "Live editing unavailable"
indicator.

### 6.6 Undo

- **In the field:** ⌘Z undoes only the person's own typing, through Yjs's undo manager. The modal already owns the keyboard
  (`data-no-shortcuts`), so the board's undo stays out of it.
- **The guard, as built:** the undo and redo of a field's typing in a closed modal are also guarded the same way (redo like
  undo), and each keeps the newest board for the check, so a late save by someone else is seen.
- **On the board after closing:** a save where you're the only author goes on your undo stack as today, one step per save. A save
  with `coEditors` doesn't, because its inverse restores the whole field and would remove someone else's text. **(call)**
- Only a save from a tab that typed in the card goes on its stack, one that ends with the first save after the session
  closes. The inverse is sent only while the field is still as that save left it: if someone's later text is in it, nothing
  is sent and the notice says "This text has changed since; undo it in the card".
- Undoing a save while a session is open arrives as an outside edit and merges per section 6.3.

### 6.7 Look of the modal, as built

The modal's backdrop no longer blurs the board behind it. With pointers and drops moving the board every frame, re-blurring it
put the modal-with-typists p95 at 33 to 50 ms; the dark scrim stays. **(call)** The look is slightly flatter.

## 7. Simulated users and proof

The owner proves this locally with simulated users. **(call)** Two tools:

- **`bun run simulate --board demo --users 19 [--draggers 5] [--typing <cardId> [--typists 3]]`:** a script that connects bots over the real socket and moves
  their pointers along smooth paths, with optional typing into a card. With a browser open, one person can see and judge what 20
  people look like, especially whether pointers jump. It also drives the load tests.
- **Playwright with several browser contexts:** real people in one test.

What must be proven in tests:
- Two contexts typing in one field converge on the same text, with no duplicates. A third context sees it live.
- Text survives, with no duplicates and two people typing, a dropped socket, a clean server restart, a `kill -9`, and an agent
  writing to the same description.
- A card opened with the socket blocked still edits and saves in solo mode.
- A pointer points at the same card for two viewers with different lanes folded.
- A viewer sees everything and can't type. A demoted or disabled user stops at once.
- An upgrade with a foreign Origin is refused.
- **20 simultaneous users panning, zooming and dragging (the owner's requirement), in two tests.** One real, measured browser
  runs every gesture, card drags included, while 19 simulated users move pointers, drop cards and type, and it must keep the
  p95 budget at each zoom level. Then 20 real browsers pan, zoom and drag at once and must all end on the same board, with every
  drag landed, no errors and server round trips with a p95 under 500 ms. That second test logs frame times but doesn't budget
  them, because 20 renderers on one machine share its CPU, so the number would measure the laptop. **(call)**
- **A smoothness check:** with one simulated pointer on a fixed path and a deliberately jittery delivery, the drawn pointer's
  frame-to-frame movement in the browser stays under a limit. This guards the owner's anti-goal directly, so a regression fails
  rather than needing someone to notice it. The builder sets the limit from measurement.

## 8. Deployment stays open

Not part of this project, but nothing here may rule out a host. This design needs one long-running process that keeps memory
between requests and accepts WebSockets. Reconnecting already handles time limits.

Fly.io (or any host running a container) fits this directly. Vercel's Functions now document WebSockets, closing them at the
function's maximum duration. What's unverified is whether every user on a board can be guaranteed to reach the same running
process, which this design needs. That, and the "Workers" product the owner mentioned, is to check when the deployment is taken
up.

## 9. Left to the builder

Message framing on the socket; exact visual styling of pointers, carets and avatars; colour derivation; exact interpolation
code; the file layout of the room code; any further limits. A real Entra sign-in remains open from stage 2 and isn't part of this.
