# Let agents use the board

Agents (Claude Code, Claude Desktop, Copilot and others) work on the board over MCP at `<board URL>/mcp`, with a
personal token that acts as you. Setting one up takes a minute:

1. **Sign in** to the board in the browser.
2. **Make a token:** your name in the toolbar → **My tokens**, type a name for the agent (say `claude-code-laptop`),
   **Create token**.
3. **Paste the setup.** Under the token, **Connect an agent** has a ready-to-paste setup for Claude Code, Claude Desktop
   and other clients, with this server's URL and the token already filled in. Copy it with one click. The token is shown
   only this once; to change the setup later, make a new token.
4. **Check it** (below), then ask the agent something like *"List my boards on smartcards"*.

## Claude Code

The token screen gives you this line, filled in. Run it in a terminal; it replaces an older `smartcards` entry and
adds the board for all your projects:

```bash
claude mcp remove smartcards -s local 2>/dev/null; claude mcp remove smartcards -s user 2>/dev/null; claude mcp add --transport http --scope user smartcards http://127.0.0.1:4020/mcp --header "Authorization: Bearer <token>"
```

Check it with `claude mcp get smartcards`: it should say `Status: ✔ Connected`. A Claude Code session that was
already open needs a restart (or `/mcp`) to pick it up. To share the setup with a project without sharing your token,
put this in its `.mcp.json` and have everyone export their own `SMARTCARDS_TOKEN`:

```json
{
  "mcpServers": {
    "smartcards": {
      "type": "http",
      "url": "https://board.example.com/mcp",
      "headers": { "Authorization": "Bearer ${SMARTCARDS_TOKEN}" }
    }
  }
}
```

## Claude Desktop

Claude Desktop's custom connectors (Settings → Connectors) are called from Anthropic's cloud, so they can't reach a
board on your computer or a private network. Use the local config with the `mcp-remote` bridge instead (needs Node.js):

1. Settings → Developer → **Edit Config** opens `claude_desktop_config.json` (macOS
   `~/Library/Application Support/Claude/`, Windows `%APPDATA%\Claude\`).
2. Paste the setup from the token screen. If the file already has `mcpServers`, add only the `smartcards` entry:

   ```json
   {
     "mcpServers": {
       "smartcards": {
         "command": "npx",
         "args": ["-y", "mcp-remote", "http://127.0.0.1:4020/mcp", "--header", "Authorization:${SMARTCARDS_AUTH}"],
         "env": { "SMARTCARDS_AUTH": "Bearer <token>" }
       }
     }
   }
   ```

   The header has no space after the colon and the token sits in `env`: that's how `mcp-remote` wants it.
3. Quit Claude Desktop completely and open it again. The board's tools show under the tools button of a new chat.

For a board on a public `https` URL, a custom connector with the `Authorization: Bearer <token>` request header works
too.

## Other clients

Any MCP client that can send a header works: give it the URL (Streamable HTTP) and `Authorization: Bearer <token>`.
Clients configured in JSON (Cursor, pi, VS Code and most others) take `{"mcpServers": {"smartcards": {"url": …,
"headers": {"Authorization": "Bearer <token>"}}}}`; the file and the key's name differ per client. Microsoft Copilot
Studio calls from Microsoft's cloud, so the board must be reachable from the internet (see the table below).

## When it doesn't connect

| What you see | Why | What to do |
|---|---|---|
| `Failed to connect`, HTTP 401 `sign in required` | the token is wrong, revoked, its owner is disabled, or the data was reset (`seed`, a new `--data`) | make a new token and run its setup again |
| `Auth: not authenticated`, and **Authenticate** fails | the entry has no `Authorization` header, so the client looks for OAuth, which the board doesn't offer (`/.well-known/*` answers 404) | add the token: run the setup from the token screen again |
| Connection refused | the server isn't running, or runs on another port | start it (`bun run dev` or `bun run start`) and check the URL |
| 403 `forbidden host` or `forbidden origin` | the agent uses a different host name than the server expects | use the URL from the token screen; a server reached by another name needs `--public-url` |
| It worked in one project but not another | a project-local `smartcards` entry wins over the user-wide one | run the setup from that project's folder, or `claude mcp remove smartcards -s local` there |
| Writes come back 403 naming a role | the token acts with your role, and a viewer's token only reads | ask a board admin for edit rights |

## How tokens work

`/mcp` and REST calls from an agent need a personal token, made in the app (Account → My tokens; shown once). The
token acts with its owner's role, so a viewer's token reads only. Only `Authorization: Bearer <token>` authenticates: other
schemes (`Basic`, …) on `/mcp` are refused, and a browser session does not open `/mcp`. A token stops working as soon as it
is revoked or its owner is disabled, which revokes it for good. Revoke a token from My tokens when an agent no longer
needs it.

Whether the four agent clients can send that header to a remote MCP server (checked October 2026):

| Client | Custom `Authorization` header | How | Verified |
|---|---|---|---|
| Claude Code | yes | `--header "Authorization: Bearer …"` or `headers` in `.mcp.json`, with `${VAR}` expansion | by running: a real `claude -p` run with that `.mcp.json` sent `Authorization: Bearer <value of $VAR>` to a local listener; also [docs](https://code.claude.com/docs/en/mcp) |
| Claude Desktop | yes | add a custom connector, then fill Request headers (fixed credentials sent on every request) | by documentation only: [support.claude.com](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp). Not run here |
| Microsoft Copilot (Copilot Studio) | yes, as one header | Tools → Add a tool → New tool → Model Context Protocol → authentication **API key**, type **Header**, header name `Authorization`; the key is entered as `Bearer <token>` including the prefix | by documentation only: [Microsoft Learn](https://learn.microsoft.com/en-us/microsoft-copilot-studio/mcp-add-existing-server-to-agent) for the options; the `Bearer ` prefix is from vendor guides (for example [Coveo](https://docs.coveo.com/en/q6gh6581/)). The server must be reachable from Microsoft's cloud. Not run here |
| pi.dev | yes | `headers` in `~/.pi/agent/mcp.json`, e.g. `"Authorization": "Bearer ${MY_TOKEN}"`, or `pi mcp add … --bearer-token-env-var` | by documentation only: [pi `mcp.md`](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/mcp.md). Not run here |

All four can; none needed a weaker server. If a client later can't, the token scheme stays as it is.

## Any command, over MCP or HTTP

The MCP tools cover the common work by name. Anything else, such as a lane's height or deletion, the board's layout,
notes, value cards or check-ins, goes through two generic tools: `apply_command { board, command }` takes any board
command and `apply_canvas_command { canvas, command }` any canvas command, in the shapes of `Command` in
`src/shared/types.ts` and `CanvasCommand` in `src/shared/canvas.ts`. They are checked exactly as the HTTP routes below
are, with your token's owner's roles, and need no token copied out of the client's config. Commands the server writes
itself (`clone.noted`, `card.arrive`, …) are refused; undo is not offered over MCP.

A non-MCP client sends the same commands over HTTP with the token as `Authorization: Bearer <token>`:
`POST /api/boards/:id/commands` and `POST /api/canvases/:id/commands`, body `{ "command": …, "actor": … }`. The actor
is an agent, `{ "kind": "agent", "agentId": "my-agent", "initiative": "request" }` when a person asked for the change
or `"self"` when the agent acts on its own. With a token, who asked (`onBehalfOf`) is always the token's owner; a
browser session always writes as the signed-in person. A malformed actor is refused with what is missing, for example
`actor.initiative is required for an agent actor ('request' or 'self')`.

```bash
curl -X POST http://127.0.0.1:4020/api/boards/demo/commands \
  -H "Authorization: Bearer $SMARTCARDS_TOKEN" -H 'content-type: application/json' \
  -d '{"command":{"type":"lane.update","laneId":"lane-1","patch":{"height":600}},"actor":{"kind":"agent","agentId":"my-agent","initiative":"request"}}'
curl -X POST http://127.0.0.1:4020/api/canvases/default/commands \
  -H "Authorization: Bearer $SMARTCARDS_TOKEN" -H 'content-type: application/json' \
  -d '{"command":{"type":"canvas.update","patch":{"name":"Portfolio"}},"actor":{"kind":"agent","agentId":"my-agent","initiative":"self"}}'
```

Canvases hold boards. Over REST: `GET /api/canvases`, `POST /api/canvases` (create; per the `createCanvas` policy), `GET /api/canvases/:id`, `POST /api/canvases/:id/commands` (canvas admin; `canvas.update` renames or changes the description, `canvas.delete`, `canvas.restore`) and `GET /api/canvases/:id/changes`; `GET /api/boards?canvas=<id>` lists one canvas's boards and `POST /api/boards` takes a `canvasId` (creating a board needs the `createBoard` permission, set by the policy; its creator becomes the board's admin). Every board has a type; all boards today are `main` (`GET /api/boards` and `list_boards` show it, and `POST /api/boards` takes an optional `type`). A type can refuse commands for its boards; the refusal is a 400 `board "<id>" is a "<type>" board, which does not allow "<command>"`. Existing boards sit on the `default` canvas, which can be renamed but never deleted. In the app, `?canvas=<id>` opens a canvas with every board on it in its own frame (fitted to all of them); `?board=<id>` still opens that board's canvas at the old view of that board. Drag a board's title bar to move it (one undo step; a move that would overlap another board is refused). Press `0` to fit the board under the pointer, `⇧0` to fit the whole canvas; both do nothing during a check-in walk. `bun run seed --canvas <id> [--x N --y N]` puts the seeded board on a canvas. `bun run demo <name>` records a walkthrough video of a feature into the main checkout's `demo-output/` (also when run from a git worktree, so the video outlives it).

**Areas.** A canvas can hold areas: tinted rectangles with a title, description and an icon or logo (the same look as board columns) that group boards. Icons come from Lucide, Tabler, Phosphor, Material Design Icons or Simple Icons (brand logos): search them all in the editor's icon picker, or narrow it to one pack; agents use MCP `search_icons`. Canvas admins press **+ Area** in the toolbar (it adds one in view and opens its editor) and click an area's title band to edit it; everyone else sees areas and the description tooltip but can't change them. Drag a board's title bar so its top-left corner lands inside an area to put it there; the area grows to fit and never shrinks on its own (**Fit to boards** in the editor tightens it). Drag a board out to take it out. Dragging an area moves its boards with it as one undo step (⌘Z). Areas don't overlap each other, and a loose board can't overlap an area. The title stays readable with the whole canvas in view. **+ Area**, area drags and Fit to boards are off during a check-in walk. Existing areas are reached by pointer only.

**Links between boards.** A link joins a card on one board to a card on another board of the same canvas. Draw one the
way you draw a relation: at Close zoom, drag from the right handle of a card to a card on the other board (start on the
outer half of the handle) and pick the type: blocks, needs or relates to. The picker says what will happen before you
choose. If you are an EDITOR of both boards, the link is active at once. If not, the other board's setting decides. A
board's ADMIN sets it under **Settings, Links** ("Links from other teams"): *Open* takes every link at once, *Needs
EDITOR approval* ("Anyone who may edit this board", the default) waits for one of that board's editors, *Needs ADMIN approval* ("A board admin") waits for one of its
board admins. A waiting link is drawn dashed. The board it waits on lists it under **Requests** on the board's action bar (on its frame), where an EDITOR
or ADMIN (as the setting says) can approve or reject it. A rejected link is not drawn; the person who asked sees who
rejected it and can dismiss it. An EDITOR of both boards activates a link at once; otherwise the receiving board's `incomingLinks` setting decides. Click a link's line to select it and press
Delete or Backspace to remove it (⌘Z brings it back); a card's editor lists its links too. If a card at one end is
deleted, the link stays and the other card shows a broken-link mark; undo the deletion and the link is whole again.
Selecting a card lights up its chain across boards. Agents can `list_links`, `add_link`, `decide_link` and `remove_link`
over MCP, with their owner's roles; there is no tool for the setting. `bun run demo links` records a walkthrough.

**Linked clones.** A card can be shown on a second board of the same canvas without being copied: it is one card, owned
by the board it was made on, and the other board (the host) holds only where it sits. To make one, drag a card onto a lane of
another board and pick Clone here (C) in the pop-up, hold ⌥ while dragging to clone at once, or use the card menu's
Clone to board. A small linked-copy mark on the clone says it is a clone and which board the card lives
on; at Close zoom its footer also names the owner's lane, so you see where it went if the owner moved it. On the owning
board the card says "Also on <board>". Edit the card from either board: the change is the owner's, with the owner's
roles, and both boards update at once; the host's log and "changed since" dots see it too. An EDITOR of the owning board
may change the card wherever it is shown. An EDITOR of the host may move the clone around the host and remove it, but not
change the card; a clone you may not edit is read-only. If the card is deleted on its owning board, the clone stays as a
greyed "Deleted on <board>" placeholder (Remove clears it), and undoing the deletion on the owner brings the card back
into place. A clone shows the generic card front, not a custom card type's
face. Agents can `clone_card`, `remove_clone` and `move_card_to_board` (a card to another board of its canvas) over MCP with their owner's roles, and `update_card`, `set_status`,
`add_note` and `move_card` given a clone's id act on its card (or move the clone). There is no tool to give a clone to
another owner.

**Moving a card to another board.** Drop a card on another board of the canvas and pick Move here (M) in the pop-up, or
use the card menu's Move to board ▸ board ▸ lane. The card leaves its board and lives on the other one under the same id,
with its history; it needs edit rights on both boards. Its relations to cards that stay become cross-board links (a
custom type becomes relates-to), links to cards on the new board become relations, clones on other boards follow it, and
a clone of it on the new board is removed. One ⌘Z moves it back, unless someone changed it on the new board since. Story
maps keep refusing cards, and a card released from a story map stays on its main board.

**Story maps.** A story map is a second kind of board for preparing work before the delivery team takes it on. Press
**Story map** on a main board's action bar (on its frame) (you need to be allowed to create boards on the canvas and to edit the board; if one exists the button
jumps to it). It appears beside its main board. Its **columns** run across the top, and each column feeds one lane of the
main board, which you choose when you add the column (**+ Column**) and can't change; a column that still holds cards
can't be removed. A column holds its cards in **slots**, top to bottom in priority order. Press **N** to make a card in
the slot under the pointer, or drag a card to a slot: if the slot is taken, the cards below move down one. A drop on
the card's own slot does nothing. Drag the **slice line** (the dashed line) down to the depth you want to commit to and
press **Release slice** (the button says how many cards it will release; it is disabled, with the reason as its title,
when there are none or you may not write on both boards). Every unreleased card above the line moves, whole, to its
column's lane on the main board and the board owns it from then on; the story map keeps a linked clone in its slot,
marked *released* and saying which lane the card is in now. The clone follows the PR 9 rules for linked clones: edit
the card on either board, and its changes land on the main board. A release is one commit across both boards, and
**⌘Z** undoes it on both in one step; it is refused once someone has changed a released card on the main board, once a
released card is no longer on the story map, or when the card is cloned on another board or linked. People who wrote on
the story map join the main board's roster with the release, and leave again when it is undone. A lane that a column
feeds can't be deleted on the main board. Agents can `create_story_map`, `add_story_column`, `place_story`, `set_slice`
and `release_slice` over MCP, with their owner's roles (a release needs EDITOR on both boards); an agent whose id or name
reads as a person on the main board can't release, and its cards can't arrive under that name. `bun run demo story-map` records a walkthrough.

**Roll-ups.** Zoom out past the Far view (the cards are all tiles) and the boards give way to generated, read-only
tiles that fade in over their frames, in two levels. Below a card width of 30 px every board becomes a **board tile**:
every status of the board with its count and share, its relations per type, and its links to other boards, Out and In
per type (a link to a card that was deleted counts on neither board), with the blocked cards and the goals. Below 18 px,
on a canvas whose boards sit in areas, the boards of each area give way to one **area tile**; a board outside every area
keeps its board tile. A canvas with no board in an area has only the board-tile level. The chip at the bottom left names
the level ("Boards", "Board tiles" or "Areas") and the level is reached by zooming alone. A tile is worked out in your
browser from the boards you
can already see, so it is live: per board an area tile shows the status roll-up (one bar by
status role), how many cards are blocked (unfinished and waiting on an unfinished card through a `blocks` or `needs` relation,
across boards too) or need attention, and the goals achieved. Cards a board only shows as a clone are never counted
twice, and a story map is listed apart with its released cards (its board tile shows only Stories and Released), and
the area tile adds the relations and links inside the area (Internal) and those leaving it (External).
Each tile shows as much as fits its box and never scrolls: it steps down to fewer rows as you zoom out, and an area
tile is a 4:3 box that replaces its area. Red dotted lines join tiles whose cards block each other; hover one to see
which cards. A row marked
"Not live" belongs to a board past the 64 the browser keeps in sync; move closer to it. Click a row, a tile's header or
a board tile's goal to jump to its source (a board tile's header and figure rows jump to the board, an area tile's header steps in
to board tiles; the story map's and the area's summed Internal and External rows are plain text): you land
zoomed in enough to see it (Fit board and Fit lane do the same on such a canvas). **Pin** in the chip holds the current
level at every zoom, for you and this tab only (× lets go). Saving a view from the picker can include **Pin level**:
opening it pins that level before the camera moves (unless that level would hide the view's own board or lane, which is
why the box is off for such a frame), and a view without a level leaves your pin alone unless it points at
something the pinned level hides. Agents over MCP can `list_views` to see each view's level and `save_view` with
`level` (`"boards"`, `"tiles"` for board tiles, a depth, which is saved as the area level, or `null` to remove it) under their owner's role; they can't read or pin the zoom
level itself. `bun run demo aggregation` records a walkthrough.

**Board access and canvas admins.** Open a board's **Settings, Access** tab to set who may edit it: *Everyone* (any member) or *Named editors only*, and to add or remove board admins and named editors (the last board admin can't be removed; viewer accounts can't be listed). The toolbar's **Canvas admins** button does the same for the canvas. Each change applies at once and ⌘Z gives it back. The frame shows the first board admin's name (and "+N") as a chip. Groups, owners and the cluster filter of earlier versions are gone; their data was converted once at start.

**Views.** A view is a named place on the canvas: an exact position and zoom, or a board, area or lane to frame, with the current filter if you like. Press **V** (or **Views** in the toolbar) to open the picker, type to search, press Enter or click to jump (about 0.4 s, instant if your system asks for reduced motion), or press 1-9 while the search is empty. Save the current place from the picker: choose Exact position or a frame, whether to include filters, and who sees it. **Just me** keeps it private to you (anyone who can read the canvas can do this); sharing with a board needs its board admin, and with an area or the whole canvas needs a canvas admin. Everyone who can read the canvas sees shared views. Views sort by name, so name a walk "1 Payments", "2 Platform". Rename, update to the current place or delete from a view's row (⌘Z undoes a shared change; personal ones have no undo). A view whose board, area or lane is gone is hidden, and shown with its reason to whoever may remove it. Views rest during a check-in walk. The saved views of older boards moved here once, as shared views of their boards. Agents can `list_views`, `save_view` and `remove_view` over MCP under their owner's role; their personal views are their owner's.
