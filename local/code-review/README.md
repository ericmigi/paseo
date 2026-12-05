# Code review (local tooling)

Eric's "code review": Gemini 4 Neon (High) first, Codex when Neon fails or is out of its 5-hour or
weekly credits. Local to this machine; never push this directory upstream. These files are a
snapshot of the live copies. Edit the live copy, then copy it back here and commit.

| File here                           | Live location                                                       | What it does                                                                   |
| ----------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `bin/code-review`                   | `~/.local/bin/code-review`                                          | The `code-review` command every agent runs                                     |
| `cc-review/`                        | `~/plugins/cc-review/`                                              | Commit gate for Codex commits: Neon, then Claude Sonnet, blocks on any finding |
| `git-hooks/pre-commit`              | `~/.codex/git-hooks/pre-commit`                                     | Global hook (`core.hooksPath` in `~/.gitconfig`) that calls the gate           |
| `lefthook-local.yml`                | `~/dev/paseo/` and `~/dev/simlock/` (git-excluded)                  | Calls the gate in repos whose `npm install` runs `lefthook install`            |
| `instructions/claude-md.md`         | "Code review" section of `~/.claude/CLAUDE.md`                      | What Claude agents are told                                                    |
| `instructions/codex-agents-md.md`   | "Code review" section of `~/.codex/AGENTS.md`                       | What Codex agents are told                                                     |
| `instructions/antigravity-rules.md` | end of `~/.gemini/config/plugins/migrated-settings/rules/claude.md` | What Antigravity agents are told                                               |

Tests: `node --test cc-review/tests/cc-review.test.mjs` and `python3 -I bin/test_code_review.py`.

Run log: `~/.local/state/code-review/runs.jsonl`, full output per run in `runs/<id>.txt`.
`code-review --log` lists recent runs. History of the setup: `LOCAL-CHANGES.md` (local, not committed).

## Restore on a fresh machine

```bash
cd ~/dev/paseo/local/code-review
mkdir -p ~/.local/bin ~/.codex/git-hooks
install -m 755 bin/code-review ~/.local/bin/code-review
mkdir -p ~/plugins && rsync -a cc-review/ ~/plugins/cc-review/
install -m 755 git-hooks/pre-commit ~/.codex/git-hooks/pre-commit
git config --global core.hooksPath ~/.codex/git-hooks
for r in paseo simlock; do
  cp lefthook-local.yml ~/dev/$r/ && git -C ~/dev/$r config core.hooksPath ~/dev/$r/.git/hooks
  grep -qx /lefthook-local.yml ~/dev/$r/.git/info/exclude || echo /lefthook-local.yml >> ~/dev/$r/.git/info/exclude
  (cd ~/dev/$r && node_modules/.bin/lefthook install --force)
done
```

Then paste the three `instructions/` sections into their files. Needs `agy` (Antigravity CLI),
`codex` and `claude` on PATH.

## Why it is shaped this way

- Neon runs in a throwaway `git worktree`, not the real checkout: agy's `write_file(*)` deny rule
  blocks its file tool, but a sandboxed `sed -i` still edited a tracked file in testing.
- Before each run `agy -p /usage` (about 3s) checks Neon's 5-hour and weekly buckets; at 1% or less
  it goes straight to Codex. Any other Neon failure also falls back.
- Codex's own commits are reviewed by Neon, with Claude as fallback, so Codex never reviews itself.
- paseo's `prepare` runs `lefthook install --force`, which wrote over the global hook on
  2026-12-03. A repo-local `core.hooksPath` keeps it out of `~/.codex/git-hooks`.

## Benchmarks (2026-12-05, commit `6464b1153`, 20 KB diff, 9 files)

| Reviewer                            | Time  | Of the 5 issues both High runs found |
| ----------------------------------- | ----- | ------------------------------------ |
| Neon High, diff in prompt (default) | 5m56s | 5                                    |
| Neon High, fetches diff itself      | 6m43s | 5                                    |
| Neon Medium, run 1                  | 3m23s | 4 (missed `close()` race)            |
| Neon Medium, run 2                  | 4m06s | 4 (missed notice routing)            |

Medium is about 40% faster but missed one real issue per run and downgraded two P1s. Default stays
High; `CODE_REVIEW_NEON_MODEL=gemini-4-neon-medium` overrides for one run.
