---
name: ship-it
description: Smartcards close-out — no pull requests. Syncs the Superpowers spec and plan, updates README/CLAUDE.md, runs the full local gate (Biome lint, typecheck, Vitest, Vite build, Playwright e2e when code changed), commits, rebases the feature branch onto main, merges it locally with a merge commit, pushes main to origin, cleans up the branch and worktree, then refreshes dependencies. Use whenever the user says "ship it", "/ship-it", "wrap up the session", "close out", "let's land this", "we're done — merge it", or otherwise wants the current branch's work finished and landed on main.
---

<!--
generated-by: install-ship-it
generated-from: ship-it@1.3.0
generated-on: 2026-10-28
steps: [spec-sync, docs-sync, local-gate, e2e-gate, local-merge, push-main, publish-demos, dependency-refresh]
-->

# Ship It — Smartcards

Takes a feature branch from "code is done" to "merged into main, pushed, cleaned up" without further prompting.
For maintainers; contributors open pull requests (CONTRIBUTING.md). This route makes **no pull request**, and CI only runs once main
is pushed, so the local gate is run in full and never skipped for code changes. Pause only for decisions that need a human (rebase conflict, spec deviation, an unclear fix).

Merge strategy: **rebase onto main, then `git merge --no-ff`**. Main gets a straight history with one merge bubble per
feature and keeps the per-task commits. Feature branches are never pushed, so rebasing them never needs a force push.

## Preconditions

- In a git repo (`git rev-parse --git-dir`).
- **Not on `main`.** Refuse and explain: this skill ships a feature branch.
- `git log main..HEAD` plus the working tree is not empty; otherwise report "nothing to ship" and stop.

### Re-entry guard

Run first on every invocation, including a resumed one. Let `BRANCH=$(git branch --show-current)`:

- If `BRANCH` has commits and `git merge-base --is-ancestor "$BRANCH" main` succeeds while the tree is clean, the work
  is already merged: go straight to [Cleanup](#step-9--clean-up). If the branch and worktree are already gone, print
  `result: <branch> was already merged; nothing left to do` and stop.
- Otherwise continue at the first step whose result is missing.

## Which steps run

Compute the change set once and reuse it. Don't re-decide per step:

```bash
CHANGED=$( { git diff main...HEAD --name-only; git diff HEAD --name-only; git ls-files --others --exclude-standard; } | sort -u )
```

- **Docs-only** (every path matches `docs/**`, `*.md` or `.claude/**`): run Steps 0, 1, 4, 6–9 (7b has nothing to do) and skip the gates.
  Say so in one line: `docs-only change: skipping local and e2e gate`.
- **No `package.json` yet** (before plan Task 1): the gates have nothing to run. Say so in one line and skip them.

## Step 0 — Spec sync (Superpowers)

Specs live in `docs/superpowers/specs/`, plans in `docs/superpowers/plans/`. Scope this to the branch's own work: the
plan tasks and spec sections touched by `CHANGED` and the conversation.

1. **Plan checkboxes:** tick (`- [x]`) every step that was actually done. Unticked steps that were not done are a
   decision: ask whether they are out of scope (note it in the plan) or whether shipping should wait.
2. **Spec matches the build:** if the implementation deviated from the design (dropped or added behaviour, changed an
   interface), update the spec. If the deviation looks unintended, ask which one is right.
3. There is no archive step for Superpowers. Don't move or rename the files.

## Step 1 — Docs sync

Runs when `CHANGED` touches `package.json`, `src/server/main.ts`, `src/server/mcp.ts`, `src/server/app.ts`,
`src/client/interaction/**` or `scripts/**`, or when this branch completes a plan task.

- `README.md`: install/run/seed commands, MCP setup line, keyboard and gesture cheat sheet.
- `CLAUDE.md`: the **Status** section (which plan tasks are done) and any command or rule that changed.

Pass = both files describe the current commands and behaviour. Don't add prose that isn't backed by the code.

## Step 2 — Local gate

Runs for every non-docs change (see [Which steps run](#which-steps-run)).

```bash
bun install --frozen-lockfile && bun run lint && bun run typecheck && bun run test && bun run build
```

Pass = exit 0. On failure, fix the underlying problem and rerun the whole command. Never weaken a test, add a
`skip` or relax a threshold to get green. If the right fix is unclear, ask.

## Step 3 — E2E gate

Runs when `CHANGED` matches `src/**`, `e2e/**`, `playwright.config.ts`, `vite.config.ts`, `index.html`,
`package.json` or `bun.lock`.

Include the `performance` project only when the change might affect performance (the rule and the list of paths are in
CLAUDE.md under Rules; when unsure, include it):

```bash
# might affect performance
bunx playwright test
# otherwise
bunx playwright test --project chromium --project access --project recovery --project card-types-removed
```

Say which one ran in one line: `e2e: performance included` or `e2e: performance skipped (<reason>)`.

If browsers are missing, run `bunx playwright install chromium` once and retry. Pass = exit 0 with no failed or flaky
tests. A flaky test is a failure: fix the flakiness, don't retry until it passes. Run this in the foreground. Don't
schedule wake-ups or re-invoke `/ship-it` while it runs.

## Step 4 — Commit

- Stage specific paths from `git status --short`. **Never** `git add -A` or `git add .`.
- Message: `emoji type(scope): subject` (✨feat, 🐛fix, ♻️refactor, ✅test, 📝docs, 🔧chore, ⚡perf, 👷ci), with a body that
  explains the *why* and the key changes. Pass it via HEREDOC. No Co-Authored-By trailers. End with the attribution
  lines the current session's system reminder specifies, if any.
- Spec/docs edits from Steps 0–1 go in a `📝 docs(<scope>): …` commit of their own when the code is already committed.
- Let hooks run. On a hook failure, fix it and make a **new** commit. Never `--amend`, never `--no-verify`.

## Step 5 — Rebase onto main

```bash
git fetch origin main 2>/dev/null; git rebase main
```

- **Conflict:** `git rebase --abort`, show the user the conflicting files, and stop. Don't auto-resolve.
- If the rebase moved the branch (main had new commits), rerun Steps 2–3 on the rebased branch before merging.

## Step 6 — Merge into main locally

Resolve absolute paths first and use `git -C` from here on:

```bash
WT=$(git rev-parse --show-toplevel)
ROOT=$(git worktree list --porcelain | head -1 | sed 's/^worktree //')
BRANCH=$(git branch --show-current)
```

- The primary checkout (`$ROOT`) must be on `main` with a clean tree (`git -C "$ROOT" status --porcelain` empty). If it
  is on another branch or dirty, another session is probably working there: stop and ask. Don't switch it.
- When working in the primary checkout itself, `git switch main` first.
- Merge:
  ```bash
  git -C "$ROOT" merge --no-ff "$BRANCH" -m "<emoji type(scope): one-line summary of the whole branch>" -m "<short list of what landed>"
  ```
- Pass = `git -C "$ROOT" merge-base --is-ancestor "$BRANCH" main` succeeds.

## Step 7 — Push main

```bash
git -C "$ROOT" push -u origin main
```

Only main is pushed; feature branches stay local. If the push is rejected (non-fast-forward), stop and report it.
Never force push.

## Step 7b — Publish demos

Runs when `CHANGED` adds or changes an `e2e/demo/<name>.demo.ts`, and always **before** Step 9 removes the worktree.
The reel is one artifact: **https://claude.ai/artifact/1ypXLTrENk1oB1BNdAFzqT** ("Super Adaptive demo reel"). Its
page lists a `DEMOS` array, newest first, and plays `videos/<slug>.mp4` from its published files.

For each such `<name>`:

1. **Video:** `bun run demo <name>` writes `$ROOT/demo-output/<name>.mp4` (the main checkout, so it outlives the
   worktree). Record it again if it is missing or older than the demo script's last commit. A failed recording is a
   failure to report, not a reason to skip the gate.
2. **Make it publishable:** the Artifact tool only takes files under the working directory, so in a worktree copy it
   to `$WT/demo-output/<name>.mp4` (git-ignored, gone with the worktree; the copy in `$ROOT` stays).
3. **Read the reel** (Artifact `read` on the URL above) and build on the saved file it names. Add an entry at the top
   of `DEMOS`, or replace the one with the same `slug`: `slug` = `<name>`, `title`, `pr` (the plan phase and branch),
   `date` (today), `length` (`ffprobe -v error -show_entries format=duration -of csv=p=0 <mp4>`, as m:ss), `summary`
   (2–4 sentences on what a user sees, from the spec's "As built"), `scenes` (the demo's `caption(...)` texts in order).
4. **Publish** to the same `url` with `files: {"videos/<name>.mp4": "demo-output/<name>.mp4"}`. Don't pass `icon` or
   `capabilities`, so the page keeps its own.
5. In the plan's or roadmap's demo item, put the reel link next to `demo <name>` (part of the Step 0 docs commit if
   it hasn't been made yet, otherwise a small `📝 docs` commit before Step 9).

If publishing fails (no Artifact tool, a refusal), say so in the final report and keep going: the mp4 is safe in
`$ROOT/demo-output/`.

## Step 8 — Dependency refresh

Runs after a successful merge when `package.json` exists, **at most once per day** (the user's policy: keep
dependencies on the latest stable versions; one refresh a day is enough).

0. **Already done today?** Skip the whole step with one line (`dependencies already refreshed today: <evidence>`) when
   any of these holds:
   ```bash
   TODAY=$(date +%Y%m%d)
   git -C "$ROOT" log main --since=midnight --oneline --grep='chore(deps)'   # today's upgrade already landed
   git -C "$ROOT" branch --list "*deps-$TODAY*"                               # today's deps branch exists (merged or not)
   git -C "$ROOT" worktree list | grep "deps-$TODAY"                          # another session is refreshing right now
   ```
   An existing branch or worktree counts even when its gate went red: the same-day retry is left to whoever owns it.
1. From `$ROOT` on main: `bun outdated`. Nothing outdated → one line (`dependencies up to date`) and skip the rest.
2. Create `chore/deps-<YYYYMMDD>` from main. For each **major** bump in the list, read its changelog for breaking
   changes first.
3. `bun update --latest`, then run the full gate (Step 2 and Step 3 in full, regardless of paths).
4. **Green:** commit `🔧 chore(deps): upgrade dependencies` (body: notable bumps and any code fixes), then run Steps 5–7
   and Step 9 for that branch.
5. **Red and the fix is clear:** fix it in the same branch and go to 4. **Red and unclear:** leave the branch unmerged,
   report which package broke what, and stop. Main stays untouched.

## Step 9 — Clean up

The branch is merged once `git merge-base --is-ancestor "$BRANCH" main` succeeds. Use `branch -d`, not `-D`: after a
rebase plus `--no-ff` merge, git recognises the branch as merged.

**In a linked worktree** (`$WT` ≠ `$ROOT`):

1. `git -C "$WT" status --porcelain` must be empty apart from ignored files. Otherwise stop and show the user.
2. If this session entered the worktree with `EnterWorktree`, call `ExitWorktree` with action `remove`. If it refuses,
   or the worktree wasn't made by the harness: `phantom delete <name>` when `phantom list` shows it, otherwise
   `git -C "$ROOT" worktree remove "$WT"`. Never `--force`. If git refuses, report it.
3. `git -C "$ROOT" branch -d "$BRANCH"`.

**In the primary checkout:** already on main after Step 6, so run `git branch -d "$BRANCH"`.

**Leftovers:** list other local branches already merged into main (`git branch --merged main`, excluding main) and
worktrees whose branch is gone (`git worktree list`). Report them in one line and offer to remove them. Don't delete
them unasked: they may belong to another session.

## Final report

End with one `result:` line, e.g.:

```
result: Merged feat/semantic-zoom into main (12 commits, gate + e2e green), pushed main; demo semantic-zoom on the reel; deps: 3 upgraded; branch + worktree cleaned up
```

## Edge cases

- **Nothing to ship:** no commits on the branch and a clean tree. Report and stop.
- **Main moved during the run** (a parallel worktree merged first): the rebase in Step 5 catches it, and the gates
  rerun before merging.
- **Gate fails only on main after merge:** this can't happen if Step 5 reran the gates. If it does, report it and don't
  push.
