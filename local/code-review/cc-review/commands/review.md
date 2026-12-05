# /review

Run the fast Claude Code staged-diff review used by the Codex pre-commit hook.

## Workflow

1. Inspect only the staged git diff.
2. Skip generated or oversized staged diffs and report omissions in the prompt.
3. Run Claude Code with a minimal review prompt and no tools.
4. Print actionable findings and exit non-zero when any finding is returned.

## Command

```bash
node ~/plugins/cc-review/scripts/cc-review.mjs precommit
```
