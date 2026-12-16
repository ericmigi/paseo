import {
  getLastWorkspaceSelection,
  navigateToWorkspace,
  type ActiveWorkspaceSelection,
} from "@/stores/navigation-active-workspace-store";
import { useKeyboardShortcutsStore } from "@/stores/keyboard-shortcuts-store";
import { useSessionStore } from "@/stores/session-store";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";
import { chatMruStore, recordChatVisit } from "../mru";
import type { SwitcherSelection } from "./candidates";
import {
  createWorkspaceSwitcherSession,
  type SwitcherKeyUpEvent,
  type SwitcherReleaseModifier,
  type WorkspaceSwitcherSnapshot,
} from "./session";
import { isWorkspaceCandidateStillLive, readWorkspaceSwitcherCandidates } from "./snapshot";

export const workspaceSwitcherSession = createWorkspaceSwitcherSession({
  onCommit(target) {
    if (!isWorkspaceCandidateStillLive(target)) {
      return;
    }
    // Recorded now, not when the screen's effect runs, so a quick second Ctrl+Tab sees it.
    recordChatVisit({
      serverId: target.serverId,
      workspaceId: target.workspaceId,
      agentId: target.agentId,
    });
    navigateToWorkspace({
      serverId: target.serverId,
      workspaceId: target.workspaceId,
      target: { kind: "agent", agentId: target.agentId },
    });
  },
});

// The chat on screen, so the switcher opens with the previous chat selected.
function currentChat(workspace: ActiveWorkspaceSelection | null): SwitcherSelection | null {
  if (!workspace) return null;
  const session = useSessionStore.getState().sessions[workspace.serverId];
  const focusedAgentId = session?.focusedAgentId ?? null;
  const focused = focusedAgentId ? session?.agents.get(focusedAgentId) : undefined;
  // Right after a switch the focus can still name the previous workspace's chat.
  const inWorkspace =
    normalizeWorkspaceOpaqueId(focused?.workspaceId) ===
    normalizeWorkspaceOpaqueId(workspace.workspaceId);
  return { ...workspace, agentId: inWorkspace ? focusedAgentId : null };
}

export function triggerWorkspaceSwitcherCycle(input: {
  delta: 1 | -1;
  releaseModifier: SwitcherReleaseModifier | null;
  currentWorkspace: ActiveWorkspaceSelection | null;
}): boolean {
  const current = currentChat(input.currentWorkspace);
  const started = workspaceSwitcherSession.triggerCycle({
    delta: input.delta,
    releaseModifier: input.releaseModifier,
    currentWorkspace: current,
    getItems: () => readWorkspaceSwitcherCandidates({ mru: chatMruStore.getOrder(), current }),
  });
  if (started) {
    // Prevent sidebar 1-9 jump badges from flashing behind the switcher HUD (e.g. Alt on web).
    useKeyboardShortcutsStore.getState().resetModifiers();
  }
  return started;
}

export function openWorkspaceSwitcherSticky(
  currentWorkspace: ActiveWorkspaceSelection | null = getLastWorkspaceSelection(),
): void {
  useKeyboardShortcutsStore.getState().resetModifiers();
  const current = currentChat(currentWorkspace);
  workspaceSwitcherSession.openSticky({
    currentWorkspace: current,
    getItems: () => readWorkspaceSwitcherCandidates({ mru: chatMruStore.getOrder(), current }),
  });
}

export function handleWorkspaceSwitcherKeyUp(event: SwitcherKeyUpEvent): boolean {
  return workspaceSwitcherSession.handleKeyUp(event);
}

export function handleWorkspaceSwitcherBlur(): void {
  workspaceSwitcherSession.handleBlur();
}

export function cancelWorkspaceSwitcherIfPending(): boolean {
  if (workspaceSwitcherSession.getSnapshot().phase !== "pending") {
    return false;
  }
  workspaceSwitcherSession.cancel();
  return true;
}

export function getWorkspaceSwitcherSnapshot(): WorkspaceSwitcherSnapshot {
  return workspaceSwitcherSession.getSnapshot();
}

export function subscribeWorkspaceSwitcher(listener: () => void): () => void {
  return workspaceSwitcherSession.subscribe(listener);
}
