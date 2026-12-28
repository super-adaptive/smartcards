# Using the board

## Meeting gestures and keys

| Gesture | Effect |
|---|---|
| ⌥-click card | toggle Done (and back) |
| ⌃-click card, then a key | open the status pop-up; the key sets that status |
| N | new card at the pointer, in the lane under it |
| Card tool (bottom bar) | click a lane to place a card; ⇧-click the tool to keep placing cards until Esc |
| click / F | flip the card (the back is read-only text, scaled to fit) |
| ⌘-click card | open the whole card in an editing modal (Esc, ✕ or the backdrop closes it) |
| scroll / ⇧-scroll | pan vertically / horizontally |
| ⌘-scroll or pinch | zoom around the pointer |
| drag a lane's bottom / right edge | resize that lane's height / all lanes' width |
| drag the value column's right edge | resize the value column |
| click a closed lane's title (▸ / ▾) | unfold / fold it for you only (Enter or Space too); double-click or F2 renames it |
| ⌘Z / ⇧⌘Z | undo / redo your own changes |
| ⌘, (Ctrl+, off macOS) or Settings | open the board settings dialog (Esc, ✕ or the backdrop closes it; unsaved edits ask first) |
| ? (or the ? button, bottom left above the zoom controls) | show / hide the shortcut legend: a floating list of every key and gesture, grouped; the board stays usable while it is open, Esc closes it, and it hides behind a card modal or the settings dialog. Viewers see the keys that change the board greyed out, and Board settings is greyed out for anyone who cannot manage the board |
| ⇧1 ⇧2 ⇧3 | zoom Far / Mid / Close (keeps the centre) |
| 0 / ⇧0 / ⇧L | fit the board under the pointer (else the focused one) / fit the whole canvas / fit lane |
| drag a board's title bar | move the board on the canvas (one undo step; refused when it would overlap another board); dropped with its top-left inside an area, it joins that area |
| drag an area's title band (admin) | move the area and its boards (one undo step) |
| the breadcrumb `Overview › canvas › board` | the Overview link leads back to every canvas; the canvas name opens another canvas; the board name fits the board |
| right-click a card, clone, line, lane, board title, area or the canvas | a menu of what your role may do there (Open, History, Set status, Change type, New board here, …); ⌃-click on a card or line keeps the status / type pop-up |
| drag from a card's right handle | draw a typed relation (pick the type by key) |
| drag an end of a relation (at Close) | onto another card: reattach it, same type; onto empty board: detach it (⌘Z restores) |
| select a card | focus mode: dims everything outside its dependency chain |
| hover a goal in a lane header (click its title to pin) | dims the cards not linked to it, also at Far; a goal with linked cards shows "N/M cards" and is achieved automatically when the last one is done |
| ▶ Start check-in, then a baseline | start a check-in (changed since last check-in / 24 h / 7 days); "Join check-in" when one is running |
| → or Space / ← (during a check-in) | next / previous stop: each open lane's header, then its open cards (blocked first, then P1→P4) |
| F (during a check-in) | flip the focused card |
| Animations (toolbar toggle) | celebrations when a card is done (small), a goal is achieved (medium) or a lane closes (banner and confetti); off, or with OS "reduce motion", the changes still apply instantly |

## Live collaboration

Everyone with a board open sees the others' pointers (smooth, labelled with a name, pointing at the same card whatever their
zoom or folded lanes), who is on the board and who is in which card, and typing in a card's title and description together.
Agents show on the cards they write to for 30 s, or for 60 s with the MCP tool `set_presence` (`card`, optional `doing`; pass
`card: null` to clear). Pointers and presence are never stored. A viewer sees all of it and can type nothing; the server
refuses their text too. A card opened with no socket (a proxy that blocks WebSockets) falls back to plain fields.

The live socket is `/api/canvases/<id>/live`, one per canvas. The client sends `{t:'subscribe', boards:[…]}` and `{t:'unsubscribe', boards:[…]}` (up to 64 boards); the server answers each subscribe with `{t:'welcome', b, connectionId, presence}` or `{t:'denied', b, reason}`, and every board message carries the board id `b`. Board changes and canvas changes arrive on the same socket. It follows the REST rule for Host and Origin, and it needs a
browser session (sign-in is always on; a personal token doesn't open one) and an Origin, so a page on another site can't use someone's cookie. Names
come from the signed-in user, never from the client. A host needs one long-running process that keeps memory between requests
and accepts WebSockets; nothing here is host specific.

To see 20 people yourself (19 others plus you), with the server running and the board open in a browser:

```bash
bun run simulate --url http://localhost:4020 --board demo --users 14 --draggers 5 --typing c-checkout-4 --typists 3
```

`--users` is how many simulated people sweep pointers across the lanes, `--draggers` adds people who move a card and drop it,
and `--typing <cardId>` makes `--typists` of them (default 3) type into that card's description. Open that card to watch.
Ctrl-C stops it. The crowd tests (`e2e/performance-crowd.spec.ts`) use the same crowd.
