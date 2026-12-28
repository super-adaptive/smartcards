# Security

Please don't report a vulnerability in a public issue. Use **Report a vulnerability** on the repository's
[Security tab](https://github.com/super-adaptive/smartcards/security/advisories/new): only the maintainers see it. Say which
version you run, what an attacker can do, and how to reproduce it.

Fixes land on `main` and in the next release; older releases are not patched.

Good to know when judging a report:

- Custom card types are trusted code that the operator installs. They are not sandboxed.
- `bun run dev` and `bun run seed --org` create sample accounts with a published password. They are for development only.
