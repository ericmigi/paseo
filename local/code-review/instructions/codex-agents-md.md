## Code review

- "Code review" means the `code-review` command (`~/.local/bin/code-review`): Gemini 4 Neon (High) first, Codex (`codex exec`, read-only) when Neon fails or is out of its 5-hour or weekly credits. "Codex review" is the old name for the same thing: when Eric says "Codex review this", run `code-review`. Say "code review" yourself.
- Usage: `code-review -C <repo> [--uncommitted | --staged | --base <ref> | --commit <sha>] "<what the change is for. Risk areas: A, B>"`. It takes 1-10 minutes; don't set `CODE_REVIEW_NEON_TIMEOUT` lower (a cut-off Neon run falls back to Codex and starts over). `code-review --log` lists recent runs. Share the findings and which reviewer ran, then ask Eric which to fix.
- Your own commits pass a gate: the global git pre-commit hook reviews the staged diff with Neon (High), falls back to Claude Sonnet, and blocks on any finding. Fix the findings and commit again.
- Do not use `git commit --no-verify` unless the user explicitly asks.
- The gate only runs for Codex sessions, so Eric's own CLI commits skip it.
