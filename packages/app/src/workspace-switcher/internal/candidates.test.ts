import { describe, expect, it } from "vitest";
import {
  buildChatSwitcherCandidates,
  isWorkspaceCandidateEligible,
  type SwitcherChatCandidate,
} from "./candidates";

function makeChat(
  agentId: string,
  overrides: Partial<SwitcherChatCandidate> = {},
): SwitcherChatCandidate {
  const serverId = overrides.serverId ?? "host-a";
  const workspaceId = overrides.workspaceId ?? "ws";
  return {
    serverId,
    workspaceId,
    workspaceKey: `${serverId}:${workspaceId}`,
    agentId,
    chatKey: `${serverId}:${agentId}`,
    chatTitle: `Chat ${agentId}`,
    name: `Workspace ${workspaceId}`,
    title: `Workspace ${workspaceId}`,
    project: { viewKey: "proj-1", name: "paseo", id: "proj-1", repoRoot: "/repo" },
    currentBranch: "main",
    prHint: null,
    changeRequestNumber: null,
    activityAt: new Date("2026-12-05T00:00:00Z"),
    background: false,
    archivingAt: null,
    ...overrides,
  };
}

function visit(agentId: string, serverId = "host-a") {
  return { serverId, workspaceId: "ws", agentId };
}

describe("buildChatSwitcherCandidates", () => {
  it("keeps visit order over newer activity, with the chat on screen first", () => {
    const a = makeChat("a", { activityAt: new Date("2026-12-05T01:00:00Z") });
    const b = makeChat("b", { activityAt: new Date("2026-12-05T02:00:00Z") });
    const c = makeChat("c", { activityAt: new Date("2026-12-05T09:00:00Z") });

    const candidates = buildChatSwitcherCandidates({
      mru: [visit("b"), visit("a"), visit("c")],
      current: { serverId: "host-a", workspaceId: "ws", agentId: "a" },
      availableChats: [c, b, a],
    });

    expect(candidates.map((item) => item.agentId)).toEqual(["a", "b", "c"]);
  });

  it("orders by the later of this device's visit and any device's view", () => {
    const at = (time: string) => new Date(`2026-12-05T${time}:00Z`).getTime();
    const candidates = buildChatSwitcherCandidates({
      // Local order says a, b, legacy; another device opened c most recently and b after a.
      mru: [
        { ...visit("a"), visitedAt: at("03:00") },
        { ...visit("b"), visitedAt: at("02:00") },
        visit("legacy"),
      ],
      current: null,
      availableChats: [
        makeChat("a"),
        makeChat("b", { viewedAt: new Date(at("04:00")) }),
        makeChat("c", { viewedAt: new Date(at("05:00")) }),
        makeChat("legacy"),
        makeChat("never"),
      ],
    });

    expect(candidates.map((item) => item.agentId)).toEqual(["c", "b", "a", "legacy", "never"]);
  });

  it("lists two chats of one workspace as separate rows", () => {
    const candidates = buildChatSwitcherCandidates({
      mru: [visit("one"), visit("two")],
      current: null,
      availableChats: [makeChat("one"), makeChat("two")],
    });

    expect(candidates.map((item) => item.chatKey)).toEqual(["host-a:one", "host-a:two"]);
  });

  it("backfills up to the limit from the most recently active chats", () => {
    const chats = ["w1", "w2", "w3", "w4", "w5", "w6"].map((id, index) =>
      makeChat(id, { activityAt: new Date(Date.UTC(2026, 11, 5, [1, 5, 3, 6, 4, 2][index])) }),
    );

    const candidates = buildChatSwitcherCandidates({
      mru: [visit("w1")],
      current: { serverId: "host-a", workspaceId: "ws", agentId: "w1" },
      availableChats: chats,
      limit: 5,
    });

    expect(candidates.map((item) => item.agentId)).toEqual(["w1", "w4", "w2", "w5", "w3"]);
  });

  it("drops chats whose workspace is background or archiving, and unknown chats", () => {
    const candidates = buildChatSwitcherCandidates({
      mru: [visit("gone"), visit("archiving"), visit("live")],
      current: null,
      availableChats: [
        makeChat("archiving", { archivingAt: "2026-12-05T05:00:00Z" }),
        makeChat("background", { background: true }),
        makeChat("live"),
      ],
    });

    expect(candidates.map((item) => item.agentId)).toEqual(["live"]);
  });

  it("keeps chats with the same id on different hosts apart", () => {
    const candidates = buildChatSwitcherCandidates({
      mru: [visit("shared", "host-b"), visit("shared", "host-a")],
      current: null,
      availableChats: [makeChat("shared"), makeChat("shared", { serverId: "host-b" })],
    });

    expect(candidates.map((item) => item.chatKey)).toEqual(["host-b:shared", "host-a:shared"]);
  });

  it("validates live eligibility before committing a frozen candidate", () => {
    expect(isWorkspaceCandidateEligible({ background: false, archivingAt: null })).toBe(true);
    expect(
      isWorkspaceCandidateEligible({ background: false, archivingAt: "2026-12-05T00:00:00Z" }),
    ).toBe(false);
    expect(isWorkspaceCandidateEligible({ background: true, archivingAt: null })).toBe(false);
    expect(isWorkspaceCandidateEligible(null)).toBe(false);
  });
});
