import { Worker } from "node:worker_threads";
import pLimit from "p-limit";

export interface HistorySearchMatch {
  agentId: string;
  role: "user" | "assistant";
  snippet: string;
  timestamp: string;
  /** Lower is better. Matches of one rank are newest first. */
  rank: number;
}

/** What the user asked one chat for, shortened: its first few messages, then its last ones. */
export interface ChatExcerpt {
  agentId: string;
  prompts: string[];
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 100;
const EXCERPT_FIRST_PROMPTS = 3;
const EXCERPT_LAST_PROMPTS = 2;
const EXCERPT_PROMPT_CHARS = 180;

// Scans every chat's messages: under a second on a few hundred chats. node:sqlite is synchronous,
// so it runs on a worker with its own read-only connection and the daemon keeps streaming
// meanwhile. WAL lets that reader run beside the daemon's writer. Each run opens and closes its
// own worker.
const WORKER_SOURCE = String.raw`
const { DatabaseSync } = require("node:sqlite");
const { parentPort, workerData } = require("node:worker_threads");
const USER_SQL = ${"`"}
  SELECT s.agent_id, json_extract(r.row, '$.timestamp') AS ts, 'user' AS role,
    json_extract(r.row, '$.item.text') AS txt
  FROM timeline_rows r JOIN timeline_scopes s ON s.id = r.scope_id
  WHERE s.subagent_id IS NULL AND r.retired_by IS NULL AND r.item_type = 'user_message'
    AND (?1 IS NULL OR s.agent_id IN (SELECT value FROM json_each(?1)))${"`"};
const ASSISTANT_SQL = ${"`"}
  SELECT s.agent_id, json_extract(r.row, '$.timestamp') AS ts, 'assistant' AS role,
    (SELECT group_concat(json_extract(t.text_json, '$'), '' ORDER BY t.seq) FROM timeline_text t
      WHERE t.scope_id = r.scope_id AND t.seq_start = r.seq_start) AS txt
  FROM timeline_rows r JOIN timeline_scopes s ON s.id = r.scope_id
  WHERE s.subagent_id IS NULL AND r.retired_by IS NULL AND r.item_type = 'assistant_message'
    AND (?1 IS NULL OR s.agent_id IN (SELECT value FROM json_each(?1)))${"`"};

function flatten(text) {
  return text.replace(/\s+/g, " ").trim();
}

function search(database, { agentIds, chats: listed, phrase, words, limit, before, after }) {
  const whole = new RegExp(phrase, "iu");
  const terms = words.map((word) => new RegExp(word, "iu"));
  const every = (hits) => hits.every(Boolean);
  const chats = new Map();
  for (const sql of [USER_SQL, ASSISTANT_SQL]) {
    for (const row of database.prepare(sql).iterate(agentIds)) {
      if (typeof row.txt !== "string") continue;
      const hits = terms.map((term) => term.test(row.txt));
      const exact = whole.test(row.txt);
      const count = hits.filter(Boolean).length + (exact ? 1 : 0);
      if (count === 0) continue;
      const ts = row.ts ?? "";
      const chat = chats.get(row.agent_id);
      if (!chat) {
        chats.set(row.agent_id, { hits, exact, count, whole: every(hits), role: row.role, txt: row.txt, ts });
        continue;
      }
      chat.hits = chat.hits.map((hit, index) => hit || hits[index]);
      chat.exact ||= exact;
      chat.whole ||= every(hits);
      if (count > chat.count || (count === chat.count && ts > chat.ts)) {
        Object.assign(chat, { count, role: row.role, txt: row.txt, ts });
      }
    }
  }

  function snippet(text) {
    const flat = flatten(text);
    const exact = whole.exec(flat);
    const found = terms.map((term) => flat.search(term)).filter((index) => index >= 0);
    const index = exact ? exact.index : found.length > 0 ? Math.min(...found) : 0;
    const start = Math.max(0, index - before);
    const end = Math.min(flat.length, index + (exact ? exact[0].length : 0) + after);
    return (start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
  }

  const matches = [];
  for (const agentId of new Set([...chats.keys(), ...Object.keys(listed)])) {
    const chat = chats.get(agentId);
    const title = listed[agentId]?.title ?? "";
    const inTitle = terms.map((term) => term.test(title));
    const exact = chat?.exact || whole.test(title);
    let rank;
    if (exact || every(inTitle)) rank = 0;
    else if (chat?.whole) rank = 1;
    else if (every(inTitle.map((hit, index) => hit || Boolean(chat?.hits[index])))) rank = 2;
    else continue;
    matches.push({
      agentId,
      role: chat?.role ?? "user",
      snippet: chat ? snippet(chat.txt) : "",
      timestamp: chat?.ts || (listed[agentId]?.activityAt ?? ""),
      rank,
    });
  }
  matches.sort((a, b) => a.rank - b.rank || (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
  return matches.slice(0, limit);
}

function excerpts(database, { agentIds, first, last, chars }) {
  const chats = new Map();
  for (const row of database.prepare(USER_SQL + " ORDER BY r.scope_id, r.seq_start").iterate(agentIds)) {
    if (typeof row.txt !== "string") continue;
    const text = flatten(row.txt).slice(0, chars);
    if (!text) continue;
    let chat = chats.get(row.agent_id);
    if (!chat) chats.set(row.agent_id, (chat = { head: [], tail: [] }));
    if (chat.head.length < first) chat.head.push(text);
    else {
      chat.tail.push(text);
      if (chat.tail.length > last) chat.tail.shift();
    }
  }
  return [...chats].map(([agentId, { head, tail }]) => ({ agentId, prompts: [...head, ...tail] }));
}

let database;
try {
  // The timeout waits out the daemon's writes and checkpoints instead of failing with SQLITE_BUSY.
  database = new DatabaseSync(workerData.path, { readOnly: true, timeout: 5000 });
  const run = workerData.operation === "search" ? search : excerpts;
  parentPort.postMessage({ result: run(database, workerData) });
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
} finally {
  database?.close();
}
`;

const ENDINGS = ["ations", "ation", "ions", "ion", "ings", "ing", "ies", "ed", "es", "e", "s", "y"];
const MIN_STEM = 4;

function literal(text: string): string {
  return text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
}

/** The words as typed, side by side, from a word start: "data" is not in "metadata". */
function phrasePattern(words: readonly string[]): string {
  const start = /^[a-z]/i.test(words[0] ?? "") ? "(?<![a-z0-9])" : "";
  return start + words.map(literal).join("\\s+");
}

/**
 * A pattern for one query word. An English word matches at a word start without its ending, so
 * "delete" also finds "deleting" and "deletion". Anything else, such as Chinese, matches as typed.
 */
function wordPattern(word: string): string {
  if (!/^[a-z]+$/i.test(word)) return literal(word);
  const lower = word.toLowerCase();
  const ending = ENDINGS.find(
    (suffix) => lower.endsWith(suffix) && lower.length - suffix.length >= MIN_STEM,
  );
  return `(?<![a-z0-9])${ending ? lower.slice(0, -ending.length) : lower}`;
}

// Searches pile up while the user types; one at a time is enough.
const slots = pLimit(1);

function runWorker<T>(workerData: Record<string, unknown>): Promise<T> {
  return slots(
    () =>
      new Promise<T>((resolve, reject) => {
        // The source is plain CommonJS, so it takes none of the parent's flags.
        const worker = new Worker(WORKER_SOURCE, {
          eval: true,
          execArgv: [],
          // node:sqlite prints an ExperimentalWarning on every worker; keep it out of the daemon's stderr.
          stderr: true,
          workerData,
        });
        worker.stderr.resume();
        worker.once("message", (reply: { result?: T; error?: string }) => {
          if (reply.result) resolve(reply.result);
          else reject(new Error(reply.error ?? "History search failed"));
        });
        worker.once("error", reject);
        // A no-op once the promise settled; otherwise an exit without a reply would hold the slot.
        worker.once("exit", (code) => {
          reject(new Error(`History search worker exited with ${code} before replying`));
        });
      }),
  );
}

/**
 * The chats that contain every word of `query`, in any order, one match per chat: the message
 * that has the most of them. Best first: the exact phrase or a title with every word, then one
 * message with every word, then the words spread over the chat. Subagent histories are left out.
 */
export function searchAgentHistory(input: {
  databasePath: string;
  query: string;
  limit?: number;
  /** Only these chats; omitted searches every root chat. */
  agentIds?: readonly string[];
  /** Titles by agent ID, matched beside the messages. A title match alone sorts by activity. */
  chats?: Readonly<Record<string, { title: string; activityAt: string }>>;
}): Promise<HistorySearchMatch[]> {
  const words = input.query.split(/\s+/).filter(Boolean);
  if (words.length === 0) return Promise.resolve([]);
  return runWorker<HistorySearchMatch[]>({
    operation: "search",
    path: input.databasePath,
    phrase: phrasePattern(words),
    words: words.map(wordPattern),
    chats: input.chats ?? {},
    limit: Math.min(MAX_LIMIT, input.limit ?? DEFAULT_LIMIT),
    before: SNIPPET_BEFORE,
    after: SNIPPET_AFTER,
    agentIds: input.agentIds ? JSON.stringify(input.agentIds) : null,
  });
}

/** What the user wrote in each chat, shortened, for a model to pick chats by. */
export function readChatExcerpts(input: {
  databasePath: string;
  agentIds: readonly string[];
}): Promise<ChatExcerpt[]> {
  return runWorker<ChatExcerpt[]>({
    operation: "excerpts",
    path: input.databasePath,
    agentIds: JSON.stringify(input.agentIds),
    first: EXCERPT_FIRST_PROMPTS,
    last: EXCERPT_LAST_PROMPTS,
    chars: EXCERPT_PROMPT_CHARS,
  });
}
