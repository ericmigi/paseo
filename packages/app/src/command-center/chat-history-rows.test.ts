import { describe, expect, it, vi } from "vitest";
import { chatHistoryRows, type ChatHistoryMatch } from "./chat-history-rows";
import type { CommandCenterAgentResult } from "./results";

const live: CommandCenterAgentResult = {
  kind: "agent",
  id: "agent:host:live",
  serverId: "host",
  agentId: "live",
  provider: "claude",
  title: "Live chat",
  subtitle: "workspace",
  activityAt: new Date("2026-12-01T00:00:00Z"),
  needsYou: false,
  background: false,
  run: () => undefined,
};

function match(agentId: string, extra: Partial<ChatHistoryMatch> = {}): ChatHistoryMatch {
  return {
    serverId: "host",
    agentId,
    role: "user",
    snippet: `${agentId} text`,
    timestamp: "2026-12-10T00:00:00Z",
    ...extra,
  };
}

const archivedAgent = {
  title: "Old chat",
  provider: "codex",
  workspaceId: "w",
  archivedAt: "2026-12-16T00:00:00Z",
};

describe("chatHistoryRows", () => {
  it("lists live and archived chats by rank, and opens an archived one read-only", () => {
    const openArchived = vi.fn();
    const rows = chatHistoryRows({
      idPrefix: "chat-history:",
      agents: [live],
      fallbackTitle: "New agent",
      openArchived,
      matches: [
        match("live", { rank: 1 }),
        match("old", { rank: 0, agent: archivedAgent }),
        match("untitled", { rank: 2, agent: { ...archivedAgent, title: null } }),
        // Neither listed nor archived: the list hides it.
        match("hidden", { rank: 0, agent: { ...archivedAgent, archivedAt: null } }),
        match("unknown", { rank: 0 }),
      ],
    });
    expect(rows.map(({ kind, id, title, subtitle }) => [kind, id, title, subtitle])).toEqual([
      ["archived-agent", "chat-history:host:old", "Old chat", "old text"],
      ["agent", "chat-history:host:live", "Live chat", "live text"],
      ["archived-agent", "chat-history:host:untitled", "New agent", "untitled text"],
    ]);
    rows[0].run();
    expect(openArchived).toHaveBeenCalledWith(
      expect.objectContaining({ id: "old", workspaceId: "w", serverId: "host" }),
    );
  });

  it("puts the newest first when a host sends no rank", () => {
    const rows = chatHistoryRows({
      idPrefix: "chat-history:",
      agents: [live, { ...live, id: "agent:host:b", agentId: "b" }],
      fallbackTitle: "New agent",
      openArchived: () => undefined,
      matches: [match("live"), match("b", { timestamp: "2026-12-11T00:00:00Z" })],
    });
    expect(rows.map((row) => row.agentId)).toEqual(["b", "live"]);
  });
});
