# Configuration and access

## Settings

| Setting | Flag | Environment | Default |
|---|---|---|---|
| Port, host | `--port`, `--host` | | `4020`, `127.0.0.1` |
| Storage | `--storage <url>` or `--data <dir>` | `SMARTCARDS_STORAGE` | `file:./data` |
| Where people reach it | `--public-url <origin>` | | `http://<host>:<port>` |
| OIDC issuer, client | | `SMARTCARDS_OIDC_ISSUER`, `SMARTCARDS_OIDC_CLIENT_ID` | |
| OIDC client secret | | `SMARTCARDS_OIDC_CLIENT_SECRET` | |
| First admin (email or username) | `--admin <email>` | `SMARTCARDS_ADMIN` | |
| First admin's password | | `SMARTCARDS_ADMIN_PASSWORD` | a printed one-time password |
| Card types directory | `--card-types <dir>` | `SMARTCARDS_CARD_TYPES` | none |
| Reverse proxies to trust for `X-Forwarded-For` (addresses or CIDR ranges) | `--trusted-proxy <list>` | `SMARTCARDS_TRUSTED_PROXIES` | none: the header is ignored |
| Password checks at once (argon2id) | | `SMARTCARDS_PASSWORD_CONCURRENCY` | the number of cores, at least 2 |
| One-click sign-in buttons for the seeded Meridian accounts (development; loopback only) | | `SMARTCARDS_DEV_QUICK_SIGN_IN=1` (set by `bun run dev`) | off |

With no settings, `bun run dev` and `bun run start` listen on loopback only. Sign-in is always on, so a new store needs `--admin <email>` (or OIDC), and `bun run seed --org` fills one with the sample organisation.

## Login and roles

Sign-in is always on. People sign in with an e-mail and a password (10 to 200 characters; ten failures in 15 minutes lock that e-mail and address out for a while), and with the OIDC provider when one is configured. A password set by someone else (the admin's initial password or a reset) must be changed at the next password sign-in. The organisation admin creates users on the Users screen; a person changes their own password from the account menu. `bun run seed --org` creates the sample organisation (every password `meridian-2027!`; refused on a store that already has accounts). The OIDC ID token's validated claims are the only source of who someone is. A
public URL must be https (cookies and redirects need it); plain http is accepted only for a loopback
host. The issuer must be single-tenant and must not let people choose their own username: use one tenant of Entra ID, not
`common`, `organizations` or `consumers` (refused at start). Register `<public-url>/auth/callback` as the redirect URI.

Everyone who signs in can read every canvas and board. Sign-in is always on, so the first organisation admin is made at start:
`--admin <email>` / `SMARTCARDS_ADMIN` promotes the account with that e-mail while no admin exists, or creates a local
account with the password from `SMARTCARDS_ADMIN_PASSWORD` (or a one-time password printed once, to be changed at the
first sign-in). With OIDC on, a sign-in that matches `--admin` while no admin exists is promoted too; the match needs a
verified e-mail (`email_verified`) or `preferred_username`. A viewer account is never made an admin. Without OIDC, when
no admin has a password, the start prints a warning; `--admin` with `SMARTCARDS_ADMIN_PASSWORD` gives a local admin
without a password that password. After that, access is set in the app.

A role belongs to a place, not to an account:

| Role | Where it comes from | May |
|---|---|---|
| viewer | a viewer-kind account (everywhere), or a member on a board whose editing is limited to named editors | read the canvas and every board on it, filter and flip cards, make their own tokens (read-only). ⌥-click, ⌃-click, N and ⌘Z do nothing |
| editor | any member while the board's editing is *everyone*; otherwise listed as a named editor | everything a viewer may, plus change cards, lanes, columns, relations, notes and run check-ins on that board |
| board admin | listed as a board admin (whoever makes a board is its first) | everything an editor may, plus board settings, the Access tab (editing rule, board admins, named editors) and approving links to the board |
| canvas admin | listed as a canvas admin (whoever makes a canvas is its first) | areas, board placement, canvas views, renaming and deleting the canvas, and the Canvas admins dialog. Not board admin of its boards |
| organisation admin | a flag on the account | the Users screen (accounts, policies) and the organisation log. No more than a member on a board or canvas until the emergency override is on |

A board and a canvas always keep at least one admin, and a viewer account can't be one. Policies on the Users screen
(organisation admins) say who may create canvases (organisation admins only, or any member) and boards (any member, or only the
canvas's admins). **Emergency override** (account menu): with a reason, an organisation admin holds board admin on every board
and canvas admin on every canvas for one hour, with a banner and a Stop button; what they change during it is marked in the
change log, and the start (with the reason) and the end go into the organisation log, which also records account changes,
policy changes and, from older versions, role changes. Override and policy routes need a browser session, not a token. A role
change applies straight away, also on pages already open. Disabling a user ends their
sessions and open live pages and revokes their tokens. Enabling them again brings neither back: they sign in and make new
tokens. The last organisation admin can't be unflagged or disabled. Under a login, a person's name on a board comes from their login.

Upgrading from before phase 3b: the first start converts groups once and keeps the old data. A board's admins are the admins of
its owning group and the groups above it plus its creator (or, with none, the old superadmins), the editors of those groups
become named editors, and editing is limited to named editors on a board in a group that had editors. Canvas admins are
the canvas's creator and the old superadmins; accounts that could only view become viewer accounts. Nobody gains or loses
more than that, and an old superadmin can use the override.


Your name next to the board name opens the account menu: **My tokens** (everyone), **Users** (organisation admins), **Change password** and **Sign out**.

## Real sign-in check

The login is proven in a real browser against a fake OIDC provider (`bun run e2e`, `e2e/access.spec.ts`; the provider is
a test helper and is never reachable from the server's own code). **A real Microsoft Entra sign-in has not been verified**:
no tenant was available for it. Do it once against a test tenant before
relying on it: sign in, check that the first admin is applied, give someone a role and check it applies.

Agents read a canvas with its areas and placements (`get_canvas`) and manage areas with `set_area` (add or edit one: either geometry or title, description and look in a call, never both), `move_area` (its boards move with it) and `remove_area` (its boards stay), and put a board in or out of an area with `place_board`. `get_canvas` is a read tool open to everyone; the four arranging tools need the canvas admin role. Agents get tools to list canvases (`list_canvases`), list boards (`list_boards`, optionally for one `canvas`) and people, read a board and its changes, create, update, move and set the status of
cards, link cards to their own lane's goals (`value_cards`), add or remove relations, and add lanes, goals and notes. Every write says whether the agent acts for a person (`initiative: "request"` with
`on_behalf_of`) or on its own (`"self"`); the board shows which.

Agents link cards across boards with `add_link` (a link that needs approval comes back pending and says who must approve it), read links with `list_links` (a board's requests are `list_links` with `state: "pending"` and the board), and answer requests with `decide_link` (`approve`, `reject` or `reopen`) and `remove_link`.

Agents read access with `list_people` (every account's id, name, e-mail, kind and disabled flag, open to everyone) and change it with `set_board_access` (add or remove a board admin or a named editor, or set the editing rule; one change per call, people by id or e-mail; needs the board's admin) and `set_canvas_admin` (add or remove a canvas admin; needs a canvas admin). Agent tokens act with their owner's current roles, and a refusal says which role is needed. `list_boards` and `get_canvas` show each board's access. A token can't start an override or change policies.
