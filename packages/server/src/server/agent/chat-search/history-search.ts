import { Worker } from "node:worker_threads";
import pLimit from "p-limit";

export interface HistorySearchMatch {
  agentId: string;
  role: "user" | "assistant";
  snippet: string;
  timestamp: string;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const SNIPPET_BEFORE = 40;
const SNIPPET_AFTER = 100;

// Scans every chat's messages: about 200ms on a few hundred chats. node:sqlite is synchronous, so
// it runs on a worker with its own read-only connection and the daemon keeps streaming meanwhile.
// WAL lets that reader run beside the daemon's writer. Each search opens and closes its own worker.
const WORKER_SOURCE = `
const { DatabaseSync } = require("node:sqlite");
const { parentPort, workerData } = require("node:worker_threads");
const { path, pattern, needle, limit, before, after, agentIds } = workerData;
const MATCH_SQL = \`
WITH hits AS (
  SELECT s.agent_id, json_extract(r.row, '$.timestamp') AS ts, 'user' AS role,
    json_extract(r.row, '$.item.text') AS txt
  FROM timeline_rows r JOIN timeline_scopes s ON s.id = r.scope_id
  WHERE s.subagent_id IS NULL AND r.retired_by IS NULL AND r.item_type = 'user_message'
    AND (?1 IS NULL OR s.agent_id IN (SELECT value FROM json_each(?1)))
    AND json_extract(r.row, '$.item.text') LIKE ?2 ESCAPE '\\\\'
  UNION ALL
  SELECT agent_id, ts, 'assistant', txt FROM (
    SELECT s.agent_id, json_extract(r.row, '$.timestamp') AS ts,
      (SELECT group_concat(json_extract(t.text_json, '$'), '' ORDER BY t.seq) FROM timeline_text t
        WHERE t.scope_id = r.scope_id AND t.seq_start = r.seq_start) AS txt
    FROM timeline_rows r JOIN timeline_scopes s ON s.id = r.scope_id
    WHERE s.subagent_id IS NULL AND r.retired_by IS NULL AND r.item_type = 'assistant_message'
      AND (?1 IS NULL OR s.agent_id IN (SELECT value FROM json_each(?1)))
  ) WHERE txt LIKE ?2 ESCAPE '\\\\'
)
SELECT agent_id, role, txt, ts FROM hits ORDER BY ts DESC\`;
function snippet(text) {
  const flat = text.replace(/\\s+/g, " ").trim();
  const index = flat.toLowerCase().indexOf(needle);
  const start = Math.max(0, index - before);
  const end = Math.min(flat.length, Math.max(index, 0) + needle.length + after);
  return (start > 0 ? "…" : "") + flat.slice(start, end) + (end < flat.length ? "…" : "");
}
let database;
try {
  // The timeout waits out the daemon's writes and checkpoints instead of failing with SQLITE_BUSY.
  database = new DatabaseSync(path, { readOnly: true, timeout: 5000 });
  const seen = new Set();
  const matches = [];
  for (const row of database.prepare(MATCH_SQL).iterate(agentIds, pattern)) {
    if (seen.has(row.agent_id) || typeof row.txt !== "string") continue;
    seen.add(row.agent_id);
    matches.push({
      agentId: row.agent_id,
      role: row.role,
      snippet: snippet(row.txt),
      timestamp: row.ts ?? "",
    });
    if (matches.length >= limit) break;
  }
  parentPort.postMessage({ matches });
} catch (error) {
  parentPort.postMessage({ error: error instanceof Error ? error.message : String(error) });
} finally {
  database?.close();
}
`;

function likePattern(query: string): string {
  return `%${query.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}

// Searches pile up while the user types; one at a time is enough.
const slots = pLimit(1);

/**
 * The chats whose user or assistant messages contain `query`, one match per chat: its newest.
 * Case-insensitive for ASCII (SQLite's LIKE). Subagent histories are left out.
 */
export function searchAgentHistory(input: {
  databasePath: string;
  query: string;
  limit?: number;
  /** Only these chats; omitted searches every root chat. */
  agentIds?: readonly string[];
}): Promise<HistorySearchMatch[]> {
  const query = input.query.trim();
  if (!query) return Promise.resolve([]);
  const limit = Math.min(MAX_LIMIT, input.limit ?? DEFAULT_LIMIT);
  return slots(
    () =>
      new Promise<HistorySearchMatch[]>((resolve, reject) => {
        // The source is plain CommonJS, so it takes none of the parent's flags.
        const worker = new Worker(WORKER_SOURCE, {
          eval: true,
          execArgv: [],
          // node:sqlite prints an ExperimentalWarning on every worker; keep it out of the daemon's stderr.
          stderr: true,
          workerData: {
            path: input.databasePath,
            pattern: likePattern(query),
            needle: query.replace(/\s+/g, " ").toLowerCase(),
            limit,
            before: SNIPPET_BEFORE,
            after: SNIPPET_AFTER,
            agentIds: input.agentIds ? JSON.stringify(input.agentIds) : null,
          },
        });
        worker.stderr.resume();
        worker.once("message", (reply: { matches?: HistorySearchMatch[]; error?: string }) => {
          if (reply.matches) resolve(reply.matches);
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
