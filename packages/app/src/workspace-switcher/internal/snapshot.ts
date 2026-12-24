import { selectPrHintFromStatus } from "@/git/pr-hint";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { buildProjects, type WorkspaceSummary } from "@/utils/projects";
import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";
import { resolveAgentLabel } from "@/panels/tab-labels";
import { isWorkspaceRootAgent } from "@/subagents/workspace-root-policy";
import { agentActivityAt } from "@/utils/agent-activity";
import {
  buildChatSwitcherCandidates,
  isWorkspaceCandidateEligible,
  type SwitcherChatCandidate,
  type SwitcherSelection,
  type SwitcherWorkspaceCandidate,
  type SwitcherWorkspaceProject,
} from "./candidates";
import type { ChatVisit } from "./mru-store";

function toCandidate(input: {
  serverId: string;
  workspace: WorkspaceSummary;
  project: SwitcherWorkspaceProject | null;
}): SwitcherWorkspaceCandidate {
  const { serverId, workspace } = input;
  const descriptor = readWorkspaceDescriptor(serverId, workspace.id);
  const prHint = descriptor?.githubRuntime?.pullRequest
    ? selectPrHintFromStatus(descriptor.githubRuntime.pullRequest, descriptor.forge)
    : null;
  return {
    serverId,
    workspaceId: workspace.id,
    workspaceKey: `${serverId}:${workspace.id}`,
    name: workspace.title ?? workspace.name,
    title: workspace.title ?? workspace.name,
    project: input.project,
    currentBranch: workspace.currentBranch,
    prHint,
    changeRequestNumber: workspace.changeRequestNumber,
    activityAt:
      workspace.statusEnteredAt ?? descriptor?.lastUserMessageAt ?? descriptor?.createdAt ?? null,
    background: workspace.background,
    archivingAt: workspace.archivingAt ?? null,
  };
}

function readWorkspaceDescriptor(
  serverId: string,
  workspaceId: string,
): WorkspaceDescriptor | undefined {
  const workspaces = useSessionStore.getState().sessions[serverId]?.workspaces;
  if (!workspaces) return undefined;
  const mapKey = resolveWorkspaceMapKeyByIdentity({ workspaces, workspaceId });
  return mapKey ? workspaces.get(mapKey) : undefined;
}

function readLiveWorkspaceCandidates(): SwitcherWorkspaceCandidate[] {
  const hostRuntime = getHostRuntimeStore();
  const hosts = hostRuntime.getHosts();
  const sessions = useSessionStore.getState().sessions;

  const projectHosts = hosts.map((host) => {
    const session = sessions[host.serverId];
    return {
      serverId: host.serverId,
      serverName: host.label,
      isOnline: hostRuntime.getSnapshot(host.serverId)?.connectionStatus === "online",
      workspaces: Array.from(session?.workspaces.values() ?? []),
      projects: Array.from(session?.projects.values() ?? []),
    };
  });

  const { projects, unownedWorkspaces } = buildProjects({ hosts: projectHosts });
  const candidates: SwitcherWorkspaceCandidate[] = [];

  for (const project of projects) {
    for (const host of project.hosts) {
      for (const workspace of host.workspaces) {
        candidates.push(
          toCandidate({
            serverId: host.serverId,
            workspace,
            project: {
              viewKey: project.viewKey,
              name: project.projectName,
              id: host.projectId,
              repoRoot: host.repoRoot,
              customIconRevision: host.customIconRevision,
              iconRevision: host.iconRevision,
            },
          }),
        );
      }
    }
  }
  for (const { serverId, workspace } of unownedWorkspaces) {
    candidates.push(toCandidate({ serverId, workspace, project: null }));
  }

  return candidates;
}

/** Root chats of every listed workspace, each carrying its workspace's fields. */
function readLiveChatCandidates(): SwitcherChatCandidate[] {
  const workspaceByKey = new Map(
    readLiveWorkspaceCandidates().map((workspace) => [workspace.workspaceKey, workspace]),
  );
  const chats: SwitcherChatCandidate[] = [];
  for (const [serverId, session] of Object.entries(useSessionStore.getState().sessions)) {
    for (const agent of session.agents.values()) {
      if (agent.archivedAt || agent.background || !agent.workspaceId) continue;
      const workspace = workspaceByKey.get(`${serverId}:${agent.workspaceId}`);
      const parent = agent.parentAgentId ? session.agents.get(agent.parentAgentId) : undefined;
      if (!workspace || !isWorkspaceRootAgent(agent, parent)) continue;
      chats.push({
        ...workspace,
        agentId: agent.id,
        chatKey: `${serverId}:${agent.id}`,
        chatTitle: resolveAgentLabel(agent.title) || agent.id,
        activityAt: agentActivityAt(agent),
        viewedAt: agent.lastViewedAt ?? null,
      });
    }
  }
  return chats;
}

export function isWorkspaceCandidateStillLive(target: SwitcherSelection): boolean {
  const session = useSessionStore.getState().sessions[target.serverId];
  const workspaces = session?.workspaces;
  if (!workspaces) return false;
  if (target.agentId) {
    const agent = session.agents.get(target.agentId);
    if (!agent || agent.archivedAt) return false;
  }
  const mapKey = resolveWorkspaceMapKeyByIdentity({
    workspaces,
    workspaceId: target.workspaceId,
  });
  const descriptor = mapKey ? workspaces.get(mapKey) : undefined;
  if (!descriptor) return false;
  return isWorkspaceCandidateEligible({
    background: descriptor.background ?? false,
    archivingAt: descriptor.archivingAt ?? null,
  });
}

export function readWorkspaceSwitcherCandidates(input: {
  mru: readonly ChatVisit[];
  current: SwitcherSelection | null;
  limit?: number;
}): SwitcherChatCandidate[] {
  return buildChatSwitcherCandidates({
    mru: input.mru,
    current: input.current,
    availableChats: readLiveChatCandidates(),
    limit: input.limit,
  });
}
