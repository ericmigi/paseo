import { useMemo, useRef, useSyncExternalStore } from "react";
import { useShallow } from "zustand/shallow";
import { useSessionStore } from "@/stores/session-store";
import type { SwitcherChatCandidate } from "./internal/candidates";
import { readWorkspaceSwitcherCandidates } from "./internal/snapshot";
import { chatMruStore } from "./mru";

export type RecentChat = SwitcherChatCandidate;

function rowSignature(chats: readonly RecentChat[]): string {
  return chats
    .map(
      (chat) =>
        `${chat.chatKey}\u0000${chat.workspaceId}\u0000${chat.chatTitle}\u0000${chat.title}`,
    )
    .join("\u0001");
}

/**
 * The chats the user opened last, newest first, the same list the Ctrl+Tab switcher shows.
 * While `active` is false (a closed drawer) the last list is kept and nothing is recomputed.
 */
export function useRecentChats(limit: number, active = true): readonly RecentChat[] {
  const mru = useSyncExternalStore(
    chatMruStore.subscribe,
    chatMruStore.getOrder,
    chatMruStore.getOrder,
  );
  // Streaming replaces the session objects but keeps these maps, so tokens do not wake this.
  const maps = useSessionStore(
    useShallow((state) =>
      Object.values(state.sessions).flatMap((session) => [
        session.agents,
        session.workspaces,
        session.projects,
      ]),
    ),
  );
  const previous = useRef<readonly RecentChat[]>([]);
  return useMemo(() => {
    if (!active) return previous.current;
    const next = readWorkspaceSwitcherCandidates({ mru, current: null, limit });
    // Streaming touches the session store constantly; keep the rows unless one really changed.
    if (rowSignature(next) === rowSignature(previous.current)) return previous.current;
    previous.current = next;
    return next;
    // `maps` is the change signal: the candidates read the store directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, limit, mru, maps]);
}
