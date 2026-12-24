import type { PrHint } from "@/git/pr-hint";
import type { ActiveWorkspaceSelection } from "@/stores/last-workspace-selection";
import type { ChatVisit } from "./mru-store";

export const DEFAULT_WORKSPACE_SWITCHER_LIMIT = 10;

export interface SwitcherWorkspaceProject {
  viewKey: string;
  name: string;
  /** The host's project ID. */
  id: string;
  repoRoot: string;
  customIconRevision?: string | null;
  iconRevision?: string;
}

export interface SwitcherWorkspaceCandidate {
  serverId: string;
  workspaceId: string;
  workspaceKey: string;
  name: string;
  title: string;
  /** Null for a workspace that belongs to no project. */
  project: SwitcherWorkspaceProject | null;
  currentBranch: string | null;
  prHint: PrHint | null;
  changeRequestNumber: number | null;
  activityAt: Date | null;
  background: boolean;
  archivingAt: string | null;
}

/** One row of the switcher: a chat, shown with the workspace it is open in. */
export interface SwitcherChatCandidate extends SwitcherWorkspaceCandidate {
  agentId: string;
  /** `serverId:agentId`. */
  chatKey: string;
  chatTitle: string;
  /** When any device last opened the chat, as the daemon recorded it. */
  viewedAt?: Date | null;
}

/** The chat on screen, or only its workspace when no chat tab is focused. */
export interface SwitcherSelection extends ActiveWorkspaceSelection {
  agentId?: string | null;
}

function compareByActivityRecency(
  left: SwitcherChatCandidate,
  right: SwitcherChatCandidate,
): number {
  const leftTime = left.activityAt?.getTime() ?? -1;
  const rightTime = right.activityAt?.getTime() ?? -1;
  if (leftTime !== rightTime) {
    return rightTime - leftTime;
  }
  return left.chatTitle.localeCompare(right.chatTitle);
}

export function isWorkspaceCandidateEligible(
  workspace: Pick<SwitcherWorkspaceCandidate, "background" | "archivingAt"> | null | undefined,
): boolean {
  return workspace != null && !workspace.background && workspace.archivingAt === null;
}

/**
 * Builds the frozen candidate list for a switcher session:
 * 1. Anchors the chat on screen at index 0 so index 1 is always the previous chat.
 * 2. Appends chats in visit order that still exist in a non-background, non-archiving workspace.
 * 3. Backfills remaining slots up to `limit` (default 10) from activity-sorted eligible chats.
 */
export function buildChatSwitcherCandidates(input: {
  mru: readonly ChatVisit[];
  current: SwitcherSelection | null;
  availableChats: readonly SwitcherChatCandidate[];
  limit?: number;
}): SwitcherChatCandidate[] {
  const limit = Math.max(0, Math.floor(input.limit ?? DEFAULT_WORKSPACE_SWITCHER_LIMIT));
  if (limit === 0) return [];

  const eligibleByKey = new Map<string, SwitcherChatCandidate>();
  for (const chat of input.availableChats) {
    if (!isWorkspaceCandidateEligible(chat) || eligibleByKey.has(chat.chatKey)) continue;
    eligibleByKey.set(chat.chatKey, chat);
  }

  const ordered: SwitcherChatCandidate[] = [];
  const included = new Set<string>();
  const includeByKey = (key: string) => {
    if (ordered.length >= limit || included.has(key)) return;
    const candidate = eligibleByKey.get(key);
    if (!candidate) return;
    included.add(key);
    ordered.push(candidate);
  };

  if (input.current?.agentId) {
    includeByKey(`${input.current.serverId}:${input.current.agentId}`);
  }
  // This device's visits and the daemon's view times (shared by every device) make one order.
  // Visits saved before times were recorded sort last, in their saved order (stable sort).
  const viewedAtByKey = new Map<string, number>();
  for (const visit of input.mru) {
    const key = `${visit.serverId}:${visit.agentId}`;
    if (viewedAtByKey.has(key)) continue;
    const sharedAt = eligibleByKey.get(key)?.viewedAt?.getTime() ?? 0;
    viewedAtByKey.set(key, Math.max(visit.visitedAt ?? 0, sharedAt));
  }
  for (const chat of eligibleByKey.values()) {
    if (chat.viewedAt && !viewedAtByKey.has(chat.chatKey)) {
      viewedAtByKey.set(chat.chatKey, chat.viewedAt.getTime());
    }
  }
  const byView = [...viewedAtByKey.entries()].sort((left, right) => right[1] - left[1]);
  for (const [key] of byView) {
    includeByKey(key);
  }

  const remaining = [...eligibleByKey.values()]
    .filter((chat) => !included.has(chat.chatKey))
    .sort(compareByActivityRecency);
  for (const chat of remaining) {
    if (ordered.length >= limit) break;
    ordered.push(chat);
  }
  return ordered;
}
