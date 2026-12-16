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

export function recordChatVisit(visit: ChatVisit): void {
  chatMruStore.recordVisit(visit);
}

export function hydrateWorkspaceMru(): Promise<void> {
  return workspaceMruStore.hydrate();
}

void hydrateWorkspaceMru();
void chatMruStore.hydrate();
