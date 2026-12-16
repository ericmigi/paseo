import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";
import { defaultHostAppearance } from "@/hosts/appearance";
import { seedSessionWorkspaces } from "@/test/seed-session";
import type { HostProfile } from "@/types/host-connection";
import { readWorkspaceSwitcherCandidates } from "./snapshot";
import { getHostRuntimeStore } from "@/runtime/host-runtime";

const SERVER_ID = "srv-switcher";

function registerHosts(serverIds: readonly string[]): void {
  const store = getHostRuntimeStore() as unknown as {
    setHostsAndSync: (hosts: HostProfile[]) => void;
  };
  store.setHostsAndSync(
    serverIds.map((serverId) => ({
      serverId,
      label: serverId,
      appearance: defaultHostAppearance(),
      lifecycle: {},
      connections: [],
      preferredConnectionId: null,
      createdAt: "2026-09-01T00:00:00.000Z",
      updatedAt: "2026-09-01T00:00:00.000Z",
    })),
  );
}

function workspace(overrides: Partial<WorkspaceDescriptor> & { id: string }): WorkspaceDescriptor {
  return {
    projectId: "prj-1",
    projectDisplayName: "Paseo",
    projectRootPath: "/repo/paseo",
    workspaceDirectory: "/repo/paseo",
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: overrides.id,
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    createdAt: null,
    lastUserMessageAt: null,
    ...overrides,
  };
}

const AGENT_TIME = new Date("2026-12-05T00:00:00.000Z");

function agent(input: Partial<Agent> & Pick<Agent, "id" | "workspaceId">): Agent {
  return {
    serverId: SERVER_ID,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: AGENT_TIME,
    updatedAt: AGENT_TIME,
    lastUserMessageAt: null,
    lastActivityAt: AGENT_TIME,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    lastError: null,
    title: input.id,
    cwd: "/repo/paseo",
    model: null,
    requiresAttention: false,
    attentionReason: null,
    attentionTimestamp: null,
    archivedAt: null,
    parentAgentId: null,
    labels: {},
    ...input,
  };
}

function seedAgents(agents: Agent[]): void {
  useSessionStore
    .getState()
    .setAgents(SERVER_ID, new Map(agents.map((entry) => [entry.id, entry])));
}

describe("readWorkspaceSwitcherCandidates", () => {
  beforeEach(() => {
    registerHosts([SERVER_ID]);
    useSessionStore.getState().initializeSession(SERVER_ID, null as unknown as DaemonClient);
  });

  afterEach(() => {
    useSessionStore.getState().clearSession(SERVER_ID);
    registerHosts([]);
  });

  it("offers a workspace with no project, with no project to show", () => {
    seedSessionWorkspaces(
      SERVER_ID,
      new Map([
        ["main", workspace({ id: "main" })],
        [
          "scratch",
          workspace({
            id: "scratch",
            projectId: null,
            projectDisplayName: null,
            projectRootPath: null,
            projectKind: null,
            workspaceKind: "directory",
            workspaceDirectory: "/home/me/.paseo/workspaces/scratch",
          }),
        ],
      ]),
    );

    seedAgents([
      agent({ id: "scratch-chat", workspaceId: "scratch" }),
      agent({ id: "main-chat", workspaceId: "main" }),
    ]);

    const candidates = readWorkspaceSwitcherCandidates({
      mru: [],
      current: { serverId: SERVER_ID, workspaceId: "scratch", agentId: "scratch-chat" },
    });

    expect(candidates.map(({ agentId, project }) => [agentId, project?.name ?? null])).toEqual([
      ["scratch-chat", null],
      ["main-chat", "Paseo"],
    ]);
  });

  it("lists each root chat once and skips archived chats and subagents", () => {
    seedSessionWorkspaces(SERVER_ID, new Map([["main", workspace({ id: "main" })]]));
    seedAgents([
      agent({ id: "first", workspaceId: "main", title: "First chat" }),
      agent({ id: "second", workspaceId: "main" }),
      agent({ id: "old", workspaceId: "main", archivedAt: AGENT_TIME }),
      agent({ id: "child", workspaceId: "main", parentAgentId: "first" }),
    ]);

    const candidates = readWorkspaceSwitcherCandidates({
      mru: [
        { serverId: SERVER_ID, workspaceId: "main", agentId: "second" },
        { serverId: SERVER_ID, workspaceId: "main", agentId: "first" },
      ],
      current: null,
    });

    expect(candidates.map(({ agentId, chatTitle }) => [agentId, chatTitle])).toEqual([
      ["second", "second"],
      ["first", "First chat"],
    ]);
  });
});
