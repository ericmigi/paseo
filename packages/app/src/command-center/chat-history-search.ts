import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openArchivedAgent, type ArchivedAgent } from "@/archived-agents";
import { selectHostFeature } from "@/runtime/host-features";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import { clearCommandCenterFocusRestoreElement } from "@/utils/command-center-focus-restore";
import { chatHistoryRows, type ChatHistoryMatch, type ChatHistoryRow } from "./chat-history-rows";
import { CHAT_MEANING_ID_PREFIX, type CommandCenterAgentResult } from "./results";
import type { CommandCenterTab } from "./tabs";

/** Typing pauses this long before the hosts are asked; each search scans every chat. */
const SEARCH_DELAY_MS = 250;
const MIN_QUERY_LENGTH = 2;
const MATCHES_PER_HOST = 50;

function openArchivedMatch(agent: ArchivedAgent): void {
  clearCommandCenterFocusRestoreElement();
  openArchivedAgent(agent);
  // Its workspace can be archived too, and navigation reveals nothing for one of those on a phone.
  usePanelStore.getState().showMobileAgent();
}

async function searchHost(
  serverId: string,
  query: string,
  agents: readonly CommandCenterAgentResult[],
): Promise<ChatHistoryMatch[]> {
  const state = useSessionStore.getState();
  const client = state.sessions[serverId]?.client;
  if (!client) return [];
  // COMPAT(chatHistoryMeaningSearch): added in v0.22.4, remove after 2027-06-28. An older host
  // does not name the chats it finds, so it searches only the ones the list already shows.
  const agentIds = selectHostFeature(state, serverId, "chatHistoryMeaningSearch")
    ? undefined
    : agents.filter((agent) => agent.serverId === serverId).map((agent) => agent.agentId);
  if (agentIds?.length === 0) return [];
  // A host that fails to answer leaves its chats out; the others still show.
  const payload = await client
    .searchAgentHistory({ query, limit: MATCHES_PER_HOST, ...(agentIds ? { agentIds } : {}) })
    .catch(() => null);
  return (payload?.matches ?? []).map((match) => Object.assign({ serverId }, match));
}

function hostsWith(feature: "chatHistorySearch" | "chatHistoryMeaningSearch"): string[] {
  const state = useSessionStore.getState();
  return Object.keys(state.sessions).filter((serverId) =>
    selectHostFeature(state, serverId, feature),
  );
}

async function searchEveryHost(
  query: string,
  agents: readonly CommandCenterAgentResult[],
): Promise<ChatHistoryMatch[]> {
  const perHost = await Promise.all(
    hostsWith("chatHistorySearch").map((serverId) => searchHost(serverId, query, agents)),
  );
  return perHost.flat();
}

/** Every host's model picks from its own chats. Fails only when no host answers. */
async function searchEveryHostByMeaning(query: string): Promise<ChatHistoryMatch[]> {
  const sessions = useSessionStore.getState().sessions;
  const answers = await Promise.allSettled(
    hostsWith("chatHistoryMeaningSearch").map(async (serverId) => {
      const client = sessions[serverId]?.client;
      if (!client) throw new Error("Host disconnected");
      const { matches } = await client.searchAgentHistory({ query, byMeaning: true });
      return matches.map((match) => Object.assign({ serverId }, match));
    }),
  );
  const answered = answers.filter((answer) => answer.status === "fulfilled");
  if (answered.length === 0) throw new Error("No host answered");
  return answered.flatMap((answer) => answer.value);
}

interface ChatSearchInput {
  /** Open on a root tab, not a sub-list. */
  open: boolean;
  tab: CommandCenterTab;
  query: string;
  agents: readonly CommandCenterAgentResult[];
  /** Names an archived chat without a title. */
  fallbackTitle: string;
}

function searchableQuery(input: ChatSearchInput): string | null {
  const query = input.query.trim();
  // All and Recent show the matches; Workspaces lists only workspaces.
  const shown = input.open && (input.tab === "all" || input.tab === "recent");
  return shown && query.length >= MIN_QUERY_LENGTH ? query : null;
}

/** Chats that contain the query's words, archived ones included, best match first. */
export function useChatHistoryMatches(input: ChatSearchInput): ChatHistoryRow[] {
  const query = searchableQuery(input);
  const [result, setResult] = useState<{ query: string; matches: ChatHistoryMatch[] }>({
    query: "",
    matches: [],
  });

  // Read at search time: the rows change with every streamed update, the search should not.
  const agentsRef = useRef(input.agents);
  agentsRef.current = input.agents;

  useEffect(() => {
    if (query === null) {
      // Reopening on the same query must not flash the last answer.
      setResult({ query: "", matches: [] });
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      void searchEveryHost(query, agentsRef.current).then((matches) => {
        if (!cancelled) setResult({ query, matches });
        return undefined;
      });
    }, SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [query]);

  const { agents, fallbackTitle } = input;
  return useMemo(() => {
    if (query === null || result.query !== query) return [];
    return chatHistoryRows({
      idPrefix: "chat-history:",
      matches: result.matches,
      agents,
      fallbackTitle,
      openArchived: openArchivedMatch,
    });
  }, [agents, fallbackTitle, query, result]);
}

export type ChatMeaningSearchStatus = "idle" | "searching" | "done" | "failed";

export interface ChatMeaningSearch {
  /** False while nothing is typed, or when no host can search by meaning. */
  available: boolean;
  status: ChatMeaningSearchStatus;
  rows: ChatHistoryRow[];
  start(): void;
}

/**
 * Chats a model on the host picks for what the query means. It costs a model call and sends chat
 * excerpts to that model, so it runs only when the user asks, never while typing.
 */
export function useChatMeaningSearch(input: ChatSearchInput): ChatMeaningSearch {
  const query = searchableQuery(input);
  // COMPAT(chatHistoryMeaningSearch): added in v0.22.4, remove gate after 2027-06-28.
  const supported = useSessionStore((state) =>
    Object.keys(state.sessions).some((serverId) =>
      selectHostFeature(state, serverId, "chatHistoryMeaningSearch"),
    ),
  );
  const [result, setResult] = useState<{
    query: string;
    status: ChatMeaningSearchStatus;
    matches: ChatHistoryMatch[];
  } | null>(null);
  const latest = useRef(0);
  // State lags a second Enter in the same frame; a second model call must not start.
  const running = useRef(false);

  // Another query or a closed Command Center makes a pending answer stale.
  useEffect(() => {
    latest.current += 1;
    running.current = false;
    setResult(null);
  }, [query]);

  const status = result && result.query === query ? result.status : "idle";
  const start = useCallback(() => {
    if (query === null || status === "done" || running.current) return;
    running.current = true;
    latest.current += 1;
    const run = latest.current;
    const finish = (next: ChatMeaningSearchStatus, matches: ChatHistoryMatch[]) => {
      if (latest.current !== run) return;
      running.current = false;
      setResult({ query, status: next, matches });
    };
    setResult({ query, status: "searching", matches: [] });
    searchEveryHostByMeaning(query).then(
      (matches) => finish("done", matches),
      () => finish("failed", []),
    );
  }, [query, status]);

  const { agents, fallbackTitle } = input;
  const rows = useMemo(
    () =>
      result && result.query === query
        ? chatHistoryRows({
            idPrefix: CHAT_MEANING_ID_PREFIX,
            matches: result.matches,
            agents,
            fallbackTitle,
            openArchived: openArchivedMatch,
          })
        : [],
    [agents, fallbackTitle, query, result],
  );
  return useMemo(
    () => ({ available: supported && query !== null, status, rows, start }),
    [query, rows, start, status, supported],
  );
}
