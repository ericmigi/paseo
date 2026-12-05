import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

import {
  normalizeFinding,
  parseClaudeReview,
  renderFindings,
  shouldRunReview,
} from "../scripts/cc-review.mjs";

const SCRIPT = path.resolve(import.meta.dirname, "../scripts/cc-review.mjs");

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    input: options.input,
    encoding: "utf8",
    stdio: options.stdio ?? "pipe",
  });
  if (options.check !== false && result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} failed:\n${result.stderr}\n${result.stdout}`);
  }
  return result;
}

function makeTempRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-test-"));
  run("git", ["init"], { cwd: repo });
  run("git", ["config", "user.email", "test@example.com"], { cwd: repo });
  run("git", ["config", "user.name", "Test User"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "demo.js"), "export const value = 1;\n");
  run("git", ["add", "demo.js"], { cwd: repo });
  run("git", ["-c", "core.hooksPath=/dev/null", "commit", "-m", "initial"], { cwd: repo });
  fs.writeFileSync(path.join(repo, "demo.js"), "export const value = 2;\n");
  run("git", ["add", "demo.js"], { cwd: repo });
  return repo;
}

function makeFakeClaude(payload, status = 0) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-claude-"));
  const bin = path.join(dir, "claude");
  fs.writeFileSync(
    bin,
    `#!/bin/sh\ncat >/dev/null\nprintf '%s\\n' ${JSON.stringify(JSON.stringify(payload))}\nexit ${status}\n`,
  );
  fs.chmodSync(bin, 0o755);
  return bin;
}

test("shouldRunReview is Codex-gated by default", () => {
  const oldEnv = { ...process.env };
  delete process.env.CODEX_PRECOMMIT_REVIEW;
  delete process.env.CODEX_SHELL;
  delete process.env.CODEX_THREAD_ID;
  delete process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE;
  delete process.env.CODEX_SKIP_CLAUDE_REVIEW;
  delete process.env.CC_REVIEW_FORCE;
  try {
    assert.equal(shouldRunReview(), false);
    process.env.CODEX_PRECOMMIT_REVIEW = "1";
    assert.equal(shouldRunReview(), true);
    process.env.CODEX_SKIP_CLAUDE_REVIEW = "1";
    assert.equal(shouldRunReview(), false);
  } finally {
    process.env = oldEnv;
  }
});

test("parseClaudeReview parses Claude JSON result strings", () => {
  const parsed = parseClaudeReview(
    JSON.stringify({
      result: JSON.stringify({ findings: [], summary: "clean" }),
    }),
  );
  assert.deepEqual(parsed, { findings: [], summary: "clean" });
});

test("renderFindings formats blocking findings", () => {
  const text = renderFindings({
    findings: [
      {
        severity: "P2",
        file: "demo.js",
        line: 1,
        title: "Bad value",
        body: "This value regresses the behavior.",
      },
    ],
    summary: "one issue",
  });
  assert.match(text, /Code review found actionable issues/);
  assert.match(text, /\[P2\] demo\.js:1 Bad value/);
});

test("normalizeFinding accepts Claude native review-ish aliases", () => {
  const finding = normalizeFinding({
    severity: "bug",
    path: "app/api/alpha/join/route.ts",
    line_start: 42,
    message:
      "The route now accepts the invite before persisting the phone details. If the second write fails, the user is accepted but loses their phone metadata, so the fix is to write those fields inside acceptAlphaInvite atomically.",
  });
  assert.equal(finding.severity, "P2");
  assert.equal(finding.file, "app/api/alpha/join/route.ts");
  assert.equal(finding.line, 42);
  assert.match(finding.body, /accepts the invite before persisting/);

  assert.equal(normalizeFinding({ severity: "info" }).severity, "P3");
});

test("renderFindings prints raw payload when Claude omits useful details", () => {
  const text = renderFindings({
    findings: [
      {
        severity: "bug",
        path: "app/api/alpha/join/route.ts",
      },
    ],
    summary: "malformed",
  });
  assert.match(text, /\[P2\] app\/api\/alpha\/join\/route\.ts:\? Finding/);
  assert.match(text, /Raw finding:/);
  assert.match(text, /"severity":"bug"/);
});

test("precommit passes when fake Claude returns no findings", () => {
  const repo = makeTempRepo();
  const fakeClaude = makeFakeClaude({
    type: "result",
    result: JSON.stringify({ findings: [], summary: "clean" }),
  });
  const result = run("node", [SCRIPT, "precommit"], {
    cwd: repo,
    check: false,
    env: {
      ...process.env,
      CODEX_PRECOMMIT_REVIEW: "1",
      CODE_REVIEW_STATE: fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-state-")),
      CC_REVIEW_SKIP_NEON: "1",
      CC_REVIEW_CLAUDE_BIN: fakeClaude,
    },
  });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /Code review passed: clean/);
});

test("precommit blocks when fake Claude returns findings", () => {
  const repo = makeTempRepo();
  const fakeClaude = makeFakeClaude({
    type: "result",
    result: JSON.stringify({
      findings: [
        {
          severity: "P1",
          file: "demo.js",
          line: 1,
          title: "Regression",
          body: "The staged change replaces the exported value with one that breaks callers expecting the original value. At runtime those callers will receive the wrong value and fail their existing assumptions. Restore the original value or update the dependent code and tests in the same staged change.",
        },
      ],
      summary: "blocked",
    }),
  });
  const result = run("node", [SCRIPT, "precommit"], {
    cwd: repo,
    check: false,
    env: {
      ...process.env,
      CODEX_PRECOMMIT_REVIEW: "1",
      CODE_REVIEW_STATE: fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-state-")),
      CC_REVIEW_SKIP_NEON: "1",
      CC_REVIEW_CLAUDE_BIN: fakeClaude,
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Code review found actionable issues/);
  assert.match(result.stderr, /\[P1\] demo\.js:1 Regression/);
  assert.match(result.stderr, /At runtime those callers will receive the wrong value/);
});

test("precommit fails closed on invalid Claude output", () => {
  const repo = makeTempRepo();
  const fakeClaude = makeFakeClaude({ type: "result", result: "not-json" });
  const result = run("node", [SCRIPT, "precommit"], {
    cwd: repo,
    check: false,
    env: {
      ...process.env,
      CODEX_PRECOMMIT_REVIEW: "1",
      CODE_REVIEW_STATE: fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-state-")),
      CC_REVIEW_SKIP_NEON: "1",
      CC_REVIEW_CLAUDE_BIN: fakeClaude,
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /could not parse Claude review output/);
});

test("precommit uses Neon first and blocks on its findings without calling Claude", () => {
  const repo = makeTempRepo();
  const fakeAgy = makeFakeClaude({
    status: "SUCCESS",
    structured_output: {
      findings: [
        {
          severity: "P1",
          file: "demo.js",
          line: 1,
          title: "Neon regression",
          body: "Neon body text.",
        },
      ],
      summary: "blocked",
    },
  });
  const result = run("node", [SCRIPT, "precommit"], {
    cwd: repo,
    check: false,
    env: {
      ...process.env,
      CODEX_PRECOMMIT_REVIEW: "1",
      CODE_REVIEW_STATE: fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-state-")),
      CC_REVIEW_AGY_BIN: fakeAgy,
      CC_REVIEW_CLAUDE_BIN: "/nonexistent/claude",
    },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Gemini 4 Neon/);
  assert.match(result.stderr, /\[P1\] demo\.js:1 Neon regression/);
});

test("precommit falls back to Claude when Neon fails (e.g. out of credits)", () => {
  const repo = makeTempRepo();
  const fakeAgy = makeFakeClaude({ status: "ERROR", error: "quota exhausted" }, 1);
  const fakeClaude = makeFakeClaude({
    type: "result",
    result: JSON.stringify({ findings: [], summary: "clean" }),
  });
  const result = run("node", [SCRIPT, "precommit"], {
    cwd: repo,
    check: false,
    env: {
      ...process.env,
      CODEX_PRECOMMIT_REVIEW: "1",
      CODE_REVIEW_STATE: fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-state-")),
      CC_REVIEW_AGY_BIN: fakeAgy,
      CC_REVIEW_CLAUDE_BIN: fakeClaude,
    },
  });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /Neon unavailable/);
  assert.match(result.stderr, /Code review passed: clean/);
});

test("precommit skips Neon when /usage shows its 5-hour limit used up", () => {
  const repo = makeTempRepo();
  const fakeAgy = makeFakeClaude({
    data: {
      groups: [
        {
          description: "Gemini 4 Neon",
          buckets: [{ window: "5h", remaining_fraction: 0, reset_time: "T" }],
        },
      ],
    },
    status: "SUCCESS",
    structured_output: {
      findings: [{ severity: "P1", file: "x", line: 1, title: "should not run", body: "b" }],
      summary: "",
    },
  });
  const fakeClaude = makeFakeClaude({
    type: "result",
    result: JSON.stringify({ findings: [], summary: "clean" }),
  });
  const result = run("node", [SCRIPT, "precommit"], {
    cwd: repo,
    check: false,
    env: {
      ...process.env,
      CODEX_PRECOMMIT_REVIEW: "1",
      CODE_REVIEW_STATE: fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-state-")),
      CC_REVIEW_AGY_BIN: fakeAgy,
      CC_REVIEW_CLAUDE_BIN: fakeClaude,
    },
  });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /Neon 5h limit used up, resets T; falling back to Claude/);
});

test("precommit logs each gate run to the shared code-review run log", () => {
  const repo = makeTempRepo();
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-state-"));
  const fakeAgy = makeFakeClaude({
    status: "SUCCESS",
    structured_output: { findings: [], summary: "clean" },
  });
  run("node", [SCRIPT, "precommit"], {
    cwd: repo,
    check: false,
    env: {
      ...process.env,
      CODEX_PRECOMMIT_REVIEW: "1",
      CODE_REVIEW_STATE: state,
      CC_REVIEW_AGY_BIN: fakeAgy,
    },
  });
  const rec = JSON.parse(fs.readFileSync(path.join(state, "runs.jsonl"), "utf8").trim());
  assert.equal(rec.source, "commit-gate");
  assert.equal(rec.reviewer, "neon");
  assert.equal(rec.exit, "passed");
});

test("parseClaudeReview prefers structured_output and rejects reviews without findings", () => {
  assert.deepEqual(
    parseClaudeReview(
      JSON.stringify({ result: "", structured_output: { findings: [], summary: "ok" } }),
    ),
    { findings: [], summary: "ok" },
  );
  assert.throws(() => parseClaudeReview(JSON.stringify({ result: "{}" })), /no findings array/);
  assert.throws(() => parseClaudeReview(JSON.stringify({ result: "null" })), /no findings array/);
  assert.throws(
    () => parseClaudeReview(JSON.stringify({ is_error: true, result: "boom" })),
    /error/,
  );
});

test("precommit blocks when the Claude fallback returns no findings array", () => {
  const repo = makeTempRepo();
  const fakeClaude = makeFakeClaude({ type: "result", result: JSON.stringify({ issues: [] }) });
  const result = run("node", [SCRIPT, "precommit"], {
    cwd: repo,
    check: false,
    env: {
      ...process.env,
      CODEX_PRECOMMIT_REVIEW: "1",
      CC_REVIEW_SKIP_NEON: "1",
      CODE_REVIEW_STATE: fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-state-")),
      CC_REVIEW_CLAUDE_BIN: fakeClaude,
    },
  });
  assert.equal(result.status, 1);
});

test("script runs main() when started through a relative path or a symlink", () => {
  const repo = makeTempRepo();
  const link = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-link-")),
    "cc-review.mjs",
  );
  fs.symlinkSync(SCRIPT, link);
  for (const entry of [link, path.relative(repo, SCRIPT)]) {
    const result = run("node", [entry, "precommit"], {
      cwd: repo,
      check: false,
      env: {
        ...process.env,
        CODEX_PRECOMMIT_REVIEW: "1",
        CC_REVIEW_SKIP_NEON: "1",
        CODE_REVIEW_STATE: fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-state-")),
        CC_REVIEW_CLAUDE_BIN: "/nonexistent/claude",
      },
    });
    assert.equal(result.status, 1, `${entry} should reach the review and fail closed`);
  }
});

test("reviewers do not inherit the hook's GIT_* variables", () => {
  const repo = makeTempRepo();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-env-"));
  const fakeAgy = path.join(dir, "agy");
  fs.writeFileSync(
    fakeAgy,
    `#!/bin/sh\nenv | grep '^GIT_' >> ${dir}/seen-env\nprintf '%s\\n' '{"status":"SUCCESS","structured_output":{"findings":[],"summary":"ok"}}'\n`,
  );
  fs.chmodSync(fakeAgy, 0o755);
  fs.writeFileSync(path.join(dir, "seen-env"), "");
  const { CC_REVIEW_SKIP_NEON: _skip, ...env } = process.env;
  const result = run("node", [SCRIPT, "precommit"], {
    cwd: repo,
    check: false,
    env: {
      ...env,
      CODEX_PRECOMMIT_REVIEW: "1",
      CODE_REVIEW_STATE: dir,
      CC_REVIEW_AGY_BIN: fakeAgy,
      GIT_INDEX_FILE: path.join(repo, ".git", "index"),
    },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(path.join(dir, "seen-env"), "utf8"), "");
});
