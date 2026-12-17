import { useEffect, useMemo, useRef, useState } from "react";
import { selectHostFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import type { CommandCenterAgentResult } from "./results";
import type { CommandCenterTab } from "./tabs";

/** Typing pauses this long before the hosts are asked; each search scans every chat. */
const SEARCH_DELAY_MS = 250;
const MIN_QUERY_LENGTH = 2;
const MATCHES_PER_HOST = 20;

interface ChatHistoryMatch {
  serverId: string;
  agentId: string;
  snippet: string;
  timestamp: string;
}

async function searchHost(
  serverId: string,
  query: string,
  agentIds: string[],
): Promise<ChatHistoryMatch[]> {
  const client = useSessionStore.getState().sessions[serverId]?.client;
  if (!client || agentIds.length === 0) return [];
  // A host that fails to answer leaves its chats out; the others still show.
  const payload = await client
    .searchAgentHistory({ query, limit: MATCHES_PER_HOST, agentIds })
    .catch(() => null);
  return (payload?.matches ?? []).map((match) => Object.assign({ serverId }, match));
}

/** Each host searches only the chats the list shows, so hidden ones cannot fill the limit. */
async function searchEveryHost(
  query: string,
  agents: readonly CommandCenterAgentResult[],
): Promise<ChatHistoryMatch[]> {
  const state = useSessionStore.getState();
  const serverIds = Object.keys(state.sessions).filter((serverId) =>
    selectHostFeature(state, serverId, "chatHistorySearch"),
  );
  const perHost = await Promise.all(
    serverIds.map((serverId) =>
      searchHost(
        serverId,
        query,
        agents.filter((agent) => agent.serverId === serverId).map((agent) => agent.agentId),
      ),
    ),
  );
  return perHost.flat();
}

/**
 * Chats whose messages contain the query, asked of every host that supports it. Each row is the
 * chat's Recent row with the matching text as its subtitle, newest match first. Chats the app
 * does not list (archived, background, subagents) are left out.
 */
export function useChatHistoryMatches(input: {
  /** Open on a root tab, not a sub-list. */
  open: boolean;
  tab: CommandCenterTab;
  query: string;
  agents: readonly CommandCenterAgentResult[];
}): CommandCenterAgentResult[] {
  const query = input.query.trim();
  // All and Recent show the matches; Workspaces lists only workspaces.
  const shown = input.open && (input.tab === "all" || input.tab === "recent");
  const active = shown && query.length >= MIN_QUERY_LENGTH;
  const [result, setResult] = useState<{ query: string; matches: ChatHistoryMatch[] }>({
    query: "",
    matches: [],
  });

  // Read at search time: the rows change with every streamed update, the search should not.
  const agentsRef = useRef(input.agents);
  agentsRef.current = input.agents;

  useEffect(() => {
    if (!active) return;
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
  }, [active, query]);

  return useMemo(() => {
    if (!active || result.query !== query) return [];
    const agentById = new Map(input.agents.map((agent) => [agent.id, agent]));
    // Not toSorted: Hermes on Android lacks it and the Command Center crashes on the first match.
    return [...result.matches]
      .sort((left, right) => right.timestamp.localeCompare(left.timestamp))
      .flatMap((match) => {
        const agent = agentById.get(`agent:${match.serverId}:${match.agentId}`);
        if (!agent) return [];
        return [
          {
            ...agent,
            id: `chat-history:${match.serverId}:${match.agentId}`,
            subtitle: match.snippet,
            activityAt: Number.isNaN(Date.parse(match.timestamp))
              ? agent.activityAt
              : new Date(match.timestamp),
          },
        ];
      });
  }, [active, input.agents, query, result]);
}
