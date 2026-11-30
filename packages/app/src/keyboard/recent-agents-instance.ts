import { useSyncExternalStore } from "react";
import { useSessionStore } from "@/stores/session-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { createRecentAgents, type RecentAgentsView } from "./recent-agents";

function recencyOf(agent: { lastUserMessageAt: Date | null; lastActivityAt: Date }): number {
  return (agent.lastUserMessageAt ?? agent.lastActivityAt).getTime();
}

// App-wide, so the order outlives a remount of the shortcut host. In memory only.
export const recentAgents = createRecentAgents({
  navigate: (agent) => {
    navigateToAgent(agent);
  },
  isAvailable: ({ serverId, agentId }) => {
    const agent = useSessionStore.getState().sessions[serverId]?.agents.get(agentId);
    return Boolean(agent && !agent.archivedAt);
  },
  // Agents not yet focused this session, by when you last talked to them: top-level, open ones.
  seed: () =>
    Object.values(useSessionStore.getState().sessions)
      .flatMap((session) => Array.from(session.agents.values()))
      .filter((agent) => !agent.archivedAt && !agent.parentAgentId && !agent.background)
      .sort((a, b) => recencyOf(b) - recencyOf(a))
      .map((agent) => ({ serverId: agent.serverId, agentId: agent.id })),
  schedule: (run, ms) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
  now: () => Date.now(),
});

export function useRecentAgentsView(): RecentAgentsView | null {
  return useSyncExternalStore(recentAgents.subscribe, recentAgents.view, recentAgents.view);
}
