import AsyncStorage from "@react-native-async-storage/async-storage";
import type { ActiveWorkspaceSelection } from "@/stores/last-workspace-selection";
import {
  CHAT_MRU_STORAGE_KEY,
  createChatMruStore,
  createWorkspaceMruStore,
  WORKSPACE_MRU_STORAGE_KEY,
  type ChatVisit,
  type WorkspaceMruStorage,
} from "./internal/mru-store";

export type { ChatVisit } from "./internal/mru-store";

function asyncStorageFor(key: string): WorkspaceMruStorage {
  return {
    read: () => AsyncStorage.getItem(key),
    write: (value) => AsyncStorage.setItem(key, value),
    clear: () => AsyncStorage.removeItem(key),
  };
}

export const workspaceMruStore = createWorkspaceMruStore(
  asyncStorageFor(WORKSPACE_MRU_STORAGE_KEY),
);

/** Chats in the order the user last looked at them, for the switcher and the recent list. */
export const chatMruStore = createChatMruStore(asyncStorageFor(CHAT_MRU_STORAGE_KEY));

export function recordWorkspaceVisit(selection: ActiveWorkspaceSelection): void {
  workspaceMruStore.recordVisit(selection);
}

const CHAT_VISIT_REFRESH_MS = 5_000;

export function recordChatVisit(visit: ChatVisit): void {
  const now = Date.now();
  const head = chatMruStore.getOrder()[0];
  // Ctrl+Tab and pane focus record the same chat back to back; skip rewriting a fresh head.
  const sameChat =
    head?.serverId === visit.serverId &&
    head.agentId === visit.agentId &&
    head.workspaceId === visit.workspaceId;
  if (sameChat && now - (head.visitedAt ?? 0) < CHAT_VISIT_REFRESH_MS) return;
  chatMruStore.recordVisit({ ...visit, visitedAt: now });
}

export function hydrateWorkspaceMru(): Promise<void> {
  return workspaceMruStore.hydrate();
}

void hydrateWorkspaceMru();
void chatMruStore.hydrate();
