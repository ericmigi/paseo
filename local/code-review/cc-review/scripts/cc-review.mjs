#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(SCRIPT_DIR, "..");
const REVIEW_SCHEMA_PATH = path.join(PLUGIN_ROOT, "schemas", "review-output.schema.json");
const DEFAULT_GENERATED_PATTERNS = [
  "*.tsbuildinfo",
  ".next/**",
  "node_modules/**",
  "dist/**",
  "build/**",
  "coverage/**",
];

function envInt(name, fallback) {
  const value = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function envFlag(name, fallback = false) {
  const value = process.env[name];
  if (value == null || value === "") {
    return fallback;
  }
  return !["0", "false", "no"].includes(String(value).toLowerCase());
}

// Git exports GIT_DIR, GIT_INDEX_FILE etc. into hooks. Our own git calls need them; the reviewers
// (agy, claude) must not inherit them, or any git they run acts on the real repo.
function reviewerEnv() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
}

function run(command, args, options = {}) {
  return spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    input: options.input,
    encoding: options.encoding ?? "utf8",
    maxBuffer: options.maxBuffer ?? 50 * 1024 * 1024,
    timeout: options.timeout,
    stdio: options.stdio ?? "pipe",
  });
}

function gitText(repoRoot, args) {
  const result = run("git", args, { cwd: repoRoot });
  if (result.status !== 0) {
    throw new Error(
      String(result.stderr || result.stdout || `git ${args.join(" ")} failed`).trim(),
    );
  }
  return result.stdout ?? "";
}

function gitBytes(repoRoot, args) {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "buffer",
    maxBuffer: 50 * 1024 * 1024,
    stdio: "pipe",
  });
  if (result.status !== 0) {
    throw new Error(
      Buffer.concat([result.stderr ?? Buffer.alloc(0), result.stdout ?? Buffer.alloc(0)])
        .toString("utf8")
        .trim(),
    );
  }
  return result.stdout ?? Buffer.alloc(0);
}

function getRepoRoot(cwd = process.cwd()) {
  const result = run("git", ["rev-parse", "--show-toplevel"], { cwd });
  if (result.status !== 0) {
    return null;
  }
  return result.stdout.trim();
}

function hasStagedDiff(repoRoot) {
  const result = run("git", ["diff", "--cached", "--quiet", "--exit-code", "--", "."], {
    cwd: repoRoot,
  });
  return result.status === 1;
}

function globToRegExp(pattern) {
  let regex = "^";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    const next = pattern[index + 1];
    if (char === "*" && next === "*") {
      regex += ".*";
      index += 1;
    } else if (char === "*") {
      regex += "[^/]*";
    } else {
      regex += char.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
    }
  }
  return new RegExp(`${regex}$`);
}

function isGeneratedPath(filePath, patterns = DEFAULT_GENERATED_PATTERNS) {
  return patterns.some((pattern) => globToRegExp(pattern).test(filePath));
}

function listStagedPaths(repoRoot) {
  return gitBytes(repoRoot, ["diff", "--cached", "--name-only", "-z", "--", "."])
    .toString("utf8")
    .split("\0")
    .filter(Boolean);
}

function buildReviewPrompt(repoRoot, options = {}) {
  const maxTotalBytes =
    options.maxTotalBytes ??
    envInt("CC_REVIEW_MAX_PROMPT_BYTES", envInt("CLAUDE_REVIEW_MAX_PROMPT_BYTES", 80000));
  const maxFileBytes =
    options.maxFileBytes ??
    envInt("CC_REVIEW_MAX_FILE_DIFF_BYTES", envInt("CLAUDE_REVIEW_MAX_FILE_DIFF_BYTES", 30000));
  const generatedPatterns = options.generatedPatterns ?? DEFAULT_GENERATED_PATTERNS;
  const paths = listStagedPaths(repoRoot);
  const lines = [
    "You are reviewing the staged git diff for actionable correctness bugs before commit.",
    "Focus only on real bugs, regressions, security issues, data loss, or missing validation introduced by the staged changes.",
    "Ignore style, naming, formatting, speculative concerns, and requests for broader refactors.",
    "Every finding must be an issue you would block the commit for.",
    "For each finding, make body verbose enough for another coding agent to fix without re-discovering the issue.",
    "Each body must explain: what staged code changed, why that is wrong, the concrete failure mode or user impact, and the specific fix expected.",
    "Point to the most relevant changed line; if the bug spans multiple lines, put the first changed line in line and describe the range in body.",
    "If diffs are omitted because they are generated or too large, mention that in the summary and do not invent findings for omitted content.",
    "Use an empty findings array if there are no actionable bugs.",
    "",
    `Repository: ${repoRoot}`,
    "",
    "Diff stat:",
    gitText(repoRoot, ["diff", "--cached", "--stat", "--", "."]).trimEnd(),
    "",
    "Diff numstat:",
    gitText(repoRoot, ["diff", "--cached", "--numstat", "--", "."]).trimEnd(),
    "",
    "Diff hunks:",
  ];

  let used = 0;
  const omitted = [];
  for (const stagedPath of paths) {
    if (isGeneratedPath(stagedPath, generatedPatterns)) {
      omitted.push(`${stagedPath} (generated/cache file)`);
      continue;
    }

    const diff = gitBytes(repoRoot, [
      "diff",
      "--cached",
      "--no-ext-diff",
      "--unified=30",
      "--",
      stagedPath,
    ]);
    if (diff.length > maxFileBytes) {
      omitted.push(`${stagedPath} (${diff.length} bytes exceeds per-file cap ${maxFileBytes})`);
      continue;
    }
    if (used + diff.length > maxTotalBytes) {
      omitted.push(`${stagedPath} (total prompt cap ${maxTotalBytes} reached)`);
      continue;
    }

    lines.push(diff.toString("utf8").replace(/\s+$/u, ""));
    used += diff.length;
  }

  if (omitted.length) {
    lines.push("", "Omitted staged diffs:", ...omitted.map((item) => `- ${item}`));
  }

  return `${lines.join("\n")}\n`;
}

function stripJsonFence(text) {
  let result = String(text ?? "").trim();
  if (!result.startsWith("```")) {
    return result;
  }
  const lines = result.split(/\r?\n/);
  if (lines[0]?.startsWith("```")) {
    lines.shift();
  }
  if (lines[lines.length - 1]?.startsWith("```")) {
    lines.pop();
  }
  return lines.join("\n").trim();
}

function parseClaudeReview(rawOutput) {
  const outer = JSON.parse(rawOutput);
  if (outer.is_error) {
    throw new Error(
      `Claude returned an error: ${String(outer.result ?? outer.subtype).slice(0, 200)}`,
    );
  }
  const result = outer.result;
  const review =
    outer.structured_output && typeof outer.structured_output === "object"
      ? outer.structured_output
      : result && typeof result === "object"
        ? result
        : JSON.parse(stripJsonFence(result));
  // A review without a findings list must block, not pass as "no findings".
  if (!review || typeof review !== "object" || !Array.isArray(review.findings)) {
    throw new Error("review has no findings array");
  }
  return review;
}

function compactSystemPrompt() {
  return [
    "You are a commit-gate reviewer.",
    'Return only JSON matching this exact shape: {"findings":[{"severity":"P0|P1|P2|P3","file":"path","line":1,"title":"short title","body":"one paragraph"}],"summary":"short summary"}.',
    "Block only concrete correctness, security, data-loss, validation, or regression bugs introduced by the staged diff.",
    "Each finding body must be verbose and fix-ready: include the changed behavior, why it fails, the likely runtime/user impact, and the expected fix.",
    "Do not report style, formatting, naming, speculative risks, or broad refactor ideas.",
    "Never use severity names like bug, warning, or issue; map them to P1, P2, or P3.",
  ].join(" ");
}

function claudeArgs({ bare = false } = {}) {
  const args = ["-p"];
  if (bare) {
    args.push("--bare");
  } else {
    args.push("--setting-sources", process.env.CC_REVIEW_SETTING_SOURCES ?? "local");
  }
  args.push(
    "--output-format",
    "json",
    "--model",
    process.env.CC_REVIEW_MODEL ?? process.env.CLAUDE_REVIEW_MODEL ?? "sonnet",
    "--effort",
    process.env.CC_REVIEW_EFFORT ?? "low",
    "--permission-mode",
    "dontAsk",
    "--tools",
    "",
    "--no-session-persistence",
    "--system-prompt",
    compactSystemPrompt(),
    "--json-schema",
    fs.readFileSync(REVIEW_SCHEMA_PATH, "utf8"),
  );
  const maxBudgetUsd =
    process.env.CC_REVIEW_MAX_BUDGET_USD ?? process.env.CLAUDE_REVIEW_MAX_BUDGET_USD;
  if (maxBudgetUsd) {
    args.push("--max-budget-usd", maxBudgetUsd);
  }
  return args;
}

function shouldTryBare() {
  return envFlag("CC_REVIEW_USE_BARE", false) || Boolean(process.env.ANTHROPIC_API_KEY);
}

function runClaude(prompt, options = {}) {
  const claudeBin = process.env.CC_REVIEW_CLAUDE_BIN ?? "claude";
  const attempts = [];
  if (options.tryBare ?? shouldTryBare()) {
    attempts.push({ bare: true });
  }
  attempts.push({ bare: false });

  let lastResult = null;
  for (const attempt of attempts) {
    const result = run(claudeBin, claudeArgs(attempt), {
      input: prompt,
      env: reviewerEnv(),
      maxBuffer: 20 * 1024 * 1024,
    });
    lastResult = result;
    const output = String(result.stdout || "");
    const detail = `${output}\n${String(result.stderr || "")}`;
    const authFailed = attempt.bare && /Not logged in|Please run \/login/i.test(detail);
    if (result.status === 0 || !authFailed) {
      return result;
    }
  }
  return lastResult;
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return "";
}

function firstNumber(...values) {
  for (const value of values) {
    if (Number.isInteger(value) && value > 0) {
      return value;
    }
    if (typeof value === "string" && /^\d+$/.test(value)) {
      return Number.parseInt(value, 10);
    }
  }
  return null;
}

function normalizeSeverity(value) {
  const raw = String(value ?? "").trim();
  if (/^P[0-3]$/i.test(raw)) {
    return raw.toUpperCase();
  }
  const lower = raw.toLowerCase();
  if (["critical", "blocker", "security"].includes(lower)) {
    return "P1";
  }
  if (["bug", "error", "high", "major"].includes(lower)) {
    return "P2";
  }
  if (["warning", "medium", "minor", "low", "issue", "info", "notice", "note"].includes(lower)) {
    return "P3";
  }
  return raw || "P?";
}

function truncateSingleLine(value, limit = 500) {
  const text = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= limit) {
    return text;
  }
  return `${text.slice(0, limit - 3)}...`;
}

function normalizeFinding(finding) {
  if (!finding || typeof finding !== "object") {
    return {
      severity: "P?",
      file: "<unknown>",
      line: "?",
      title: "Malformed finding",
      body: truncateSingleLine(finding),
      raw: finding,
    };
  }

  const line = firstNumber(
    finding.line,
    finding.line_start,
    finding.lineStart,
    finding.start_line,
    finding.startLine,
    finding.lineNumber,
    finding.line_number,
  );
  const body = firstString(
    finding.body,
    finding.description,
    finding.message,
    finding.details,
    finding.rationale,
    finding.recommendation,
  );
  const title = firstString(finding.title, finding.summary, finding.issue, finding.rule, body);
  const normalized = {
    severity: normalizeSeverity(
      finding.severity ?? finding.type ?? finding.kind ?? finding.category,
    ),
    file:
      firstString(
        finding.file,
        finding.path,
        finding.filename,
        finding.file_path,
        finding.filePath,
      ) || "<unknown>",
    line: line ?? "?",
    title: title || "Finding",
    body,
    raw: finding,
  };
  return normalized;
}

function renderFindings(review) {
  const findings = Array.isArray(review.findings) ? review.findings : [];
  if (!findings.length) {
    const summary = String(review.summary ?? "").trim();
    return summary
      ? `Codex pre-commit: Code review passed: ${summary}\n`
      : "Codex pre-commit: Code review passed.\n";
  }

  const lines = ["Codex pre-commit: Code review found actionable issues:"];
  for (const finding of findings) {
    const normalized = normalizeFinding(finding);
    lines.push(
      `[${normalized.severity}] ${normalized.file}:${normalized.line} ${normalized.title}`,
    );
    if (normalized.body && normalized.body !== normalized.title) {
      lines.push(`  ${normalized.body}`);
    }
    if (!normalized.body || normalized.line === "?" || normalized.title === "Finding") {
      lines.push(`  Raw finding: ${truncateSingleLine(JSON.stringify(normalized.raw))}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function runRepoLocalPreCommit() {
  if (process.env.CODEX_SKIP_REPO_LOCAL_HOOK === "1") {
    return 0;
  }

  const commonDirResult = run("git", ["rev-parse", "--git-common-dir"], { cwd: process.cwd() });
  if (commonDirResult.status !== 0) {
    return 0;
  }

  const commonDir = commonDirResult.stdout.trim();
  const localHook = path.resolve(process.cwd(), commonDir, "hooks", "pre-commit");
  if (!fs.existsSync(localHook)) {
    return 0;
  }
  try {
    fs.accessSync(localHook, fs.constants.X_OK);
  } catch {
    return 0;
  }

  const thisHook = process.env.CC_REVIEW_HOOK_PATH
    ? fs.realpathSync(process.env.CC_REVIEW_HOOK_PATH)
    : null;
  const localHookReal = fs.realpathSync(localHook);
  if (thisHook && localHookReal === thisHook) {
    return 0;
  }

  process.stderr.write("Codex pre-commit: running repo-local pre-commit hook...\n");
  const result = run(localHookReal, [], {
    cwd: process.cwd(),
    env: { ...process.env, CODEX_SKIP_REPO_LOCAL_HOOK: "1" },
    stdio: "inherit",
  });
  return result.status ?? 1;
}

function shouldRunReview() {
  if (process.env.CODEX_SKIP_CLAUDE_REVIEW === "1" || process.env.CC_REVIEW_SKIP === "1") {
    return false;
  }
  if (process.env.CODEX_PRECOMMIT_REVIEW === "1" || process.env.CC_REVIEW_FORCE === "1") {
    return true;
  }
  return Boolean(
    process.env.CODEX_SHELL ||
    process.env.CODEX_THREAD_ID ||
    process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE,
  );
}

function commandExists(command) {
  const result = run("sh", ["-c", `command -v "$1" >/dev/null 2>&1`, "sh", command]);
  return result.status === 0;
}

function runPrecommit(options = {}) {
  if (!shouldRunReview()) {
    return runRepoLocalPreCommit();
  }

  const repoRoot = getRepoRoot(process.cwd());
  if (!repoRoot) {
    return 0;
  }

  if (!hasStagedDiff(repoRoot)) {
    return runRepoLocalPreCommit();
  }

  gateRec = {
    id: `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}-${process.pid}`,
    ts: new Date().toISOString(),
    source: "commit-gate",
    caller: "codex",
    repo: repoRoot,
    target: "--staged",
    start: Date.now(),
  };
  const prompt = buildReviewPrompt(repoRoot);
  gateRec.diff_bytes = Buffer.byteLength(prompt);
  let review = runNeon(prompt);
  if (review) {
    gateRec.reviewer = "neon";
    return finishReview(review);
  }
  gateRec.reviewer = "claude";

  if (!commandExists(process.env.CC_REVIEW_CLAUDE_BIN ?? "claude")) {
    process.stderr.write("Codex pre-commit: claude CLI is not installed or not on PATH.\n");
    logGate({ exit: "review-failed" });
    return envFlag("CC_REVIEW_FAIL_OPEN", false) ? runRepoLocalPreCommit() : 1;
  }

  process.stderr.write(
    "Codex pre-commit: running fast Claude Code review on staged diff (Neon fallback)...\n",
  );
  const claude = runClaude(prompt, options);
  if (claude.status !== 0) {
    process.stderr.write("Codex pre-commit: Claude review failed.\n");
    if (claude.stdout) {
      process.stderr.write(String(claude.stdout));
    }
    if (claude.stderr) {
      process.stderr.write(String(claude.stderr));
    }
    logGate({ exit: "review-failed" });
    return envFlag("CC_REVIEW_FAIL_OPEN", false) ? runRepoLocalPreCommit() : 1;
  }

  try {
    review = parseClaudeReview(claude.stdout);
  } catch (error) {
    process.stderr.write(
      `Codex pre-commit: could not parse Claude review output: ${error.message}\n`,
    );
    process.stderr.write(String(claude.stdout || ""));
    logGate({ exit: "review-failed" });
    return envFlag("CC_REVIEW_FAIL_OPEN", false) ? runRepoLocalPreCommit() : 1;
  }
  return finishReview(review);
}

// Eric's "code review": Gemini 4 Neon (High) first. Returns the parsed review, or null to fall back to Claude.
function runNeon(prompt) {
  const agyBin = process.env.CC_REVIEW_AGY_BIN ?? "agy";
  if (process.env.CC_REVIEW_SKIP_NEON === "1") {
    gateRec.fallback_reason = "CC_REVIEW_SKIP_NEON=1";
    return null;
  }
  if (!commandExists(agyBin)) {
    gateRec.fallback_reason = "agy not on PATH";
    process.stderr.write("Codex pre-commit: agy not on PATH; falling back to Claude.\n");
    return null;
  }
  const spent = neonOutOfCredits(agyBin);
  if (spent) {
    gateRec.fallback_reason = spent;
    process.stderr.write(`Codex pre-commit: ${spent}; falling back to Claude.\n`);
    return null;
  }
  // Empty scratch dir, not the repo: agy's deny rules don't stop sandboxed shell writes.
  const neonDir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-review-neon-"));
  process.stderr.write("Codex pre-commit: running Gemini 4 Neon (High) review on staged diff...\n");
  const timeout = envInt("CC_REVIEW_NEON_TIMEOUT", 600);
  const result = run(
    agyBin,
    [
      `-p=${compactSystemPrompt()} The full staged diff is below; do not use any tools.\n\n${prompt}`,
      "--model",
      process.env.CC_REVIEW_NEON_MODEL ?? "gemini-4-neon-high",
      "--output-format",
      "json",
      "--json-schema",
      fs.readFileSync(REVIEW_SCHEMA_PATH, "utf8"),
      "--settings",
      JSON.stringify({ permissions: { deny: ["write_file(*)", "command(*)"] } }),
      "--print-timeout",
      `${timeout}s`,
    ],
    {
      cwd: neonDir,
      env: reviewerEnv(),
      maxBuffer: 20 * 1024 * 1024,
      timeout: (timeout + 60) * 1000,
    },
  );
  fs.rmSync(neonDir, { recursive: true, force: true });
  gateRec.t_neon = Math.round((Date.now() - gateRec.start) / 100) / 10;
  const output = String(result.stdout || "");
  try {
    const data = JSON.parse(output.slice(output.indexOf("{")));
    const review = data.structured_output ?? JSON.parse(stripJsonFence(data.response));
    if (result.status === 0 && data.status === "SUCCESS" && Array.isArray(review?.findings)) {
      return review;
    }
  } catch {}
  // Any failure (out of 5-hour/weekly credits, timeout, bad output) falls back to Claude.
  const detail = `${String(result.stderr || "")}\n${output}`.trim().split("\n").pop() ?? "";
  gateRec.fallback_reason = `exit ${result.status}: ${detail.slice(0, 300)}`;
  process.stderr.write(
    `Codex pre-commit: Neon unavailable (${gateRec.fallback_reason}); falling back to Claude.\n`,
  );
  return null;
}

// `agy -p /usage` (about 3s) reports the 5-hour and weekly limits Neon shares. Null when unknown.
function neonOutOfCredits(agyBin) {
  const result = run(agyBin, ["-p=/usage", "--output-format", "json", "--print-timeout", "60s"], {
    env: reviewerEnv(),
    timeout: 90 * 1000,
  });
  const output = String(result.stdout || "");
  let stack;
  try {
    stack = [JSON.parse(output.slice(output.indexOf("{")))];
  } catch {
    return null;
  }
  while (stack.length) {
    const node = stack.pop();
    if (node && typeof node === "object") {
      if (Array.isArray(node.buckets) && String(node.description ?? "").includes("Neon")) {
        const spent = node.buckets.find((b) => (b.remaining_fraction ?? 1) <= 0.01);
        if (spent) {
          return `Neon ${spent.window} limit used up, resets ${spent.reset_time}`;
        }
      }
      stack.push(...Object.values(node));
    }
  }
  return null;
}

// Same run log as ~/.local/bin/code-review (`code-review --log` shows both). Logging never blocks a commit.
let gateRec = {};
function logGate(extra) {
  try {
    const { start, ...rec } = { ...gateRec, ...extra };
    rec.t_total = Math.round((Date.now() - (start ?? Date.now())) / 100) / 10;
    const dir =
      process.env.CODE_REVIEW_STATE ?? path.join(os.homedir(), ".local", "state", "code-review");
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, "runs.jsonl"), `${JSON.stringify(rec)}\n`);
  } catch {}
}

function finishReview(review) {
  process.stderr.write(renderFindings(review));
  const findings = Array.isArray(review.findings) ? review.findings : [];
  const counts = { P0: 0, P1: 0, P2: 0, P3: 0 };
  for (const f of findings) {
    const s = normalizeFinding(f).severity;
    counts[s] = (counts[s] ?? 0) + 1;
  }
  logGate({ exit: findings.length ? "blocked" : "passed", findings: counts });
  if (findings.length) {
    return 1;
  }
  return runRepoLocalPreCommit();
}

function printUsage() {
  process.stdout.write("Usage: node scripts/cc-review.mjs precommit\n");
}

function main() {
  const command = process.argv[2] ?? "precommit";
  if (command === "precommit" || command === "review") {
    process.exitCode = runPrecommit();
    return;
  }
  if (command === "--help" || command === "help") {
    printUsage();
    return;
  }
  process.stderr.write(`Unknown command: ${command}${os.EOL}`);
  printUsage();
  process.exitCode = 2;
}

function isEntryPoint() {
  try {
    return (
      fs.realpathSync(fileURLToPath(import.meta.url)) ===
      fs.realpathSync(path.resolve(process.argv[1] ?? ""))
    );
  } catch {
    return false;
  }
}

if (isEntryPoint()) {
  main();
}

export {
  buildReviewPrompt,
  claudeArgs,
  parseClaudeReview,
  renderFindings,
  runPrecommit,
  shouldRunReview,
  normalizeFinding,
};
