# Smartcards

A visual-management board for work done by people and agents: an infinite canvas of flippable cards on business-value
swimlanes. Status is a colour and a badge, never a column. It is built for the daily or weekly check-in, where one person
walks a room of 15 to 20 stakeholders through what is open, while agents create and update cards over REST and MCP.

![A Smartcards board with cards on value lanes](docs/assets/board.png)

- **Value first:** lanes are business goals, and cards link to the goals they serve.
- **Made for the room:** check-in mode, one-key status changes, and no dialogs in the way of a meeting.
- **One canvas, many boards:** areas, links and clones across boards, blocked chains, and roll-ups as you zoom out.
- **Live:** everyone sees the others' pointers, presence and typing.
- **Agents are colleagues:** an MCP server with personal tokens; every change is logged with who made it and for whom.
- **Yours to host:** one process, with files, SQLite, Postgres or Supabase for storage. Password sign-in, optional OIDC.

## Try it

With Docker:

```bash
docker build -t smartcards https://github.com/super-adaptive/smartcards.git
docker run -p 127.0.0.1:4020:4020 -v smartcards:/data -e SMARTCARDS_ADMIN=you@example.com smartcards
```

Open http://localhost:4020 and sign in with the one-time password from the log.

Or from a checkout, with [Bun](https://bun.sh) and a sample organisation to click around in:

```bash
bun install
bun run dev      # http://localhost:5173, one-click sign-ins on the sign-in page
```

## Documentation

| | |
|---|---|
| [Using the board](docs/using-the-board.md) | gestures, keys and live collaboration |
| [Let agents use the board](docs/agents.md) | MCP setup for Claude, Copilot and others |
| [Configuration and access](docs/configuration.md) | settings, sign-in, roles |
| [Deploying](docs/deployment.md) | Docker, Terraform examples, upgrades, backups |
| [Card types](docs/card-types.md) | cards with their own fields and behaviour |
| [Developing](docs/development.md) | running, seeding, storage backends, tests |
| [Design](docs/superpowers/specs/2026-10-28-smartcards-design.md) | what it is meant to be, and why |

## Status

Young, and in use by its makers. Signing in with a real Microsoft Entra tenant has not been verified: OIDC is tested against
a fake provider only. The AWS Terraform example is validated but has never been applied.

## Contributing

Bug reports and pull requests are welcome: see [CONTRIBUTING.md](CONTRIBUTING.md). Report a security problem privately, as
[SECURITY.md](SECURITY.md) describes.

## License

Copyright (C) 2026 AppLab.nl. Smartcards is free software under the [GNU Affero General Public License, version 3](LICENSE)
(`AGPL-3.0-only`). If you change it and let others use it over a network, you must offer them your source. For other terms,
contact AppLab.nl. The packages it is built on keep their own licenses: [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md).
