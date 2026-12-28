# Contributing

Thanks for helping. For anything bigger than a small fix, open an issue first, so we can agree on the direction before you
spend time on it.

## Set up

You need [Bun](https://bun.sh) 1.3.5, the version CI and the Docker image use.

```bash
bun install
bun run dev                                   # http://localhost:5173 with a sample organisation
bun run lint && bun run typecheck && bun run test && bun run build
bunx playwright install chromium              # once
bunx playwright test --project chromium --project access --project recovery --project card-types-removed
```

More in [docs/development.md](docs/development.md). The rules the code follows are in [CLAUDE.md](CLAUDE.md), under Rules;
they hold for people and agents alike. If you change the client's rendering, canvas or gestures, also run
`bunx playwright test --project performance` on a quiet machine: CI doesn't.

## Pull requests

- Branch from `main` and keep a pull request to one subject.
- Add a test for what you change, and update the docs that describe it.
- Write commits as `emoji type(scope): subject`, e.g. `🐛 fix(canvas): keep the selection after undo`, with the why in the body.
- After changing a dependency, run `bun run licenses`.
- You may use AI tools. You are responsible for what you submit: read it, test it, and be able to explain it.

## Contributor License Agreement

Smartcards is licensed under AGPL-3.0, and AppLab.nl may also offer it under other terms. That takes your permission for what you
contribute, so every contributor accepts the [CLA](CLA.md) by ticking its box in the pull request. You keep the copyright on
your work.
