## Code review

"Code review" means one thing: the `code-review` command (`~/.local/bin/code-review`). It runs Gemini 4 Neon (High) through `agy`, and falls back to Codex (`codex exec`, read-only) when Neon fails or is out of its 5-hour or weekly credits. Its first line says which reviewer ran. Both read the repo and its conventions, not only the diff, and neither may edit files. "Codex review" is the old name for the same thing: when Eric says "Codex review this", run `code-review`. Say "code review" yourself, never "Codex review".

After finishing implementation and before committing, run a code review:

```bash
code-review -C <repo-or-worktree> [--uncommitted | --staged | --base <ref> | --commit <sha>] "<2-3 lines: what the change is for. Risk areas: A, B, C>"
```

- Default target is `--uncommitted`. Use `--base origin/main` for a branch, `--commit <sha>` after committing.
- It takes 1-10 minutes: run it with Bash `run_in_background: true` and wait for the notification. Don't poll. Don't set `CODE_REVIEW_NEON_TIMEOUT` lower: a cut-off Neon run falls back to Codex and starts over, which is slower. It prints a progress line to stderr every minute.
- Every run (and every commit-gate run) is logged: `code-review --log` lists recent runs with reviewer, time, findings and any fallback reason; the full output of each run is in `~/.local/state/code-review/runs/<id>.txt` (path printed on the first line).
- It asks for findings with severity and file:line, and "no issues" for each risk area you named.
- `CODE_REVIEW_SKIP_NEON=1` forces the Codex reviewer (for testing the fallback, or when Eric asks for Codex specifically).
- Don't use the `codex:codex-rescue` agent or `/codex:review` for this any more: they skip Neon.

Share the findings with Eric (say which reviewer ran) and ask which issues, if any, to address before committing. Do not silently fix or ignore findings. Exception: if Eric already said to review and push, fix the findings you agree with, re-validate, push, and report what the review found and what you changed.

Commits made by Codex also pass a gate: the global git hook (`~/.codex/git-hooks/pre-commit`, `core.hooksPath` in `~/.gitconfig`) runs `~/plugins/cc-review/scripts/cc-review.mjs`, which reviews the staged diff with Neon (High), falls back to Claude Sonnet, and blocks the commit on any finding. It only runs for Codex sessions. Repos whose `npm install` runs `lefthook install` (paseo, simlock) set a local `core.hooksPath` and call the gate from `lefthook-local.yml`; otherwise lefthook overwrites the global hook.
