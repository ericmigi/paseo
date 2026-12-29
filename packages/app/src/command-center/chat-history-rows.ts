import type { AgentHistorySearchPayload } from "@getpaseo/client/internal/daemon-client";
import type { ArchivedAgent } from "@/archived-agents";
import type { CommandCenterAgentResult, CommandCenterArchivedAgentResult } from "./results";

export type ChatHistoryMatch = AgentHistorySearchPayload["matches"][number] & { serverId: string };
export type ChatHistoryRow = CommandCenterAgentResult | CommandCenterArchivedAgentResult;

function matchedAt(match: ChatHistoryMatch, fallback: Date): Date {
  return Number.isNaN(Date.parse(match.timestamp)) ? fallback : new Date(match.timestamp);
}

/**
 * A row for each matched chat with the matching text as its subtitle, best match first. A live
 * chat keeps its Recent row; an archived one opens read-only. Chats that are neither, such as a
 * live chat the list hides, are left out.
 */
export function chatHistoryRows(input: {
  idPrefix: string;
  matches: readonly ChatHistoryMatch[];
  agents: readonly CommandCenterAgentResult[];
  fallbackTitle: string;
  openArchived(agent: ArchivedAgent): void;
}): ChatHistoryRow[] {
  const liveById = new Map(input.agents.map((agent) => [agent.id, agent]));
  // Not toSorted: Hermes on Android lacks it and the Command Center crashes on the first match.
  const ordered = [...input.matches].sort(
    (left, right) =>
      (left.rank ?? 0) - (right.rank ?? 0) || right.timestamp.localeCompare(left.timestamp),
  );
  return ordered.flatMap<ChatHistoryRow>((match) => {
    const id = `${input.idPrefix}:${match.serverId}:${match.agentId}`;
    const live = liveById.get(`agent:${match.serverId}:${match.agentId}`);
    if (live) {
      return [
        { ...live, id, subtitle: match.snippet, activityAt: matchedAt(match, live.activityAt) },
      ];
    }
    const { agent } = match;
    if (!agent?.archivedAt || !agent.workspaceId) return [];
    const archived: ArchivedAgent = {
      kind: "archived-agent",
      serverId: match.serverId,
      workspaceId: agent.workspaceId,
      id: match.agentId,
      title: agent.title,
      provider: agent.provider,
      archivedAt: new Date(agent.archivedAt),
    };
    return [
      {
        kind: "archived-agent",
        id,
        serverId: match.serverId,
        workspaceId: agent.workspaceId,
        agentId: match.agentId,
        provider: agent.provider,
        title: agent.title || input.fallbackTitle,
        subtitle: match.snippet,
        activityAt: matchedAt(match, archived.archivedAt),
        run: () => input.openArchived(archived),
      },
    ];
  });
}
