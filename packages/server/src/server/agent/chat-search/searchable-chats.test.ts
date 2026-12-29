import { parentAddressLabels } from "@getpaseo/protocol/agent-labels";
import { expect, test } from "vitest";
import { searchableChats } from "./searchable-chats.js";

test("offers chats a person can open, not the agents working inside them", () => {
  const child = (parent: string, serverId = "here") =>
    parentAddressLabels({ agentId: parent, serverId });
  const records = [
    { id: "live", workspaceId: "w1", labels: {} },
    { id: "archived", workspaceId: "w1", labels: {}, archivedAt: "2026-12-16T00:00:00Z" },
    { id: "archived-homeless", labels: {}, archivedAt: "2026-12-16T00:00:00Z" },
    { id: "internal", workspaceId: "w1", labels: {}, internal: true },
    { id: "subagent", workspaceId: "w1", labels: child("live") },
    { id: "orphan", workspaceId: "w1", labels: child("deleted") },
    { id: "own-workspace", workspaceId: "w2", labels: child("live") },
    { id: "from-another-host", workspaceId: "w1", labels: child("live", "there") },
  ];
  expect(searchableChats(records, "here").map((chat) => chat.id)).toEqual([
    "live",
    "archived",
    "own-workspace",
    "from-another-host",
  ]);
});
