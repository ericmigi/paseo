import equal from "fast-deep-equal";
import { z } from "zod";
import type { ActiveWorkspaceSelection } from "@/stores/last-workspace-selection";

export const WORKSPACE_MRU_STORAGE_KEY = "paseo:workspace-mru";
export const CHAT_MRU_STORAGE_KEY = "paseo:chat-mru";
const DEFAULT_MAX_MRU_ENTRIES = 40;

export interface WorkspaceMruStorage {
  read(): Promise<string | null>;
  write(value: string): Promise<void>;
  clear(): Promise<void>;
}

/** A chat the user opened: the agent and the workspace it was open in. */
export interface ChatVisit extends ActiveWorkspaceSelection {
  agentId: string;
  /** Epoch ms of the visit; absent on entries saved before it was recorded. */
  visitedAt?: number;
}

const WorkspaceMruEntrySchema: z.ZodType<ActiveWorkspaceSelection> = z.strictObject({
  serverId: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1),
});

const ChatMruEntrySchema: z.ZodType<ChatVisit> = z.strictObject({
  serverId: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1),
  agentId: z.string().trim().min(1),
  visitedAt: z.number().optional(),
});

export interface MruStore<T> {
  getOrder(): readonly T[];
  recordVisit(entry: T): void;
  hydrate(): Promise<void>;
  isHydrated(): boolean;
  subscribe(listener: () => void): () => void;
}

export type WorkspaceMruStore = MruStore<ActiveWorkspaceSelection>;

function createMruStore<T>(
  storage: WorkspaceMruStorage,
  entry: { schema: z.ZodType<T>; keyOf: (value: T) => string },
  options?: { maxEntries?: number },
): MruStore<T> {
  const maxEntries = Math.max(1, options?.maxEntries ?? DEFAULT_MAX_MRU_ENTRIES);
  const listSchema = z.array(entry.schema);
  let order: T[] = [];
  let hydrated = false;
  let hydrationPromise: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  function dedupeAndCap(entries: readonly T[]): T[] {
    const seen = new Set<string>();
    const result: T[] = [];
    for (const value of entries) {
      const key = entry.keyOf(value);
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(value);
      if (result.length >= maxEntries) break;
    }
    return result;
  }

  function parseStoredOrder(stored: string | null): T[] | null {
    if (!stored) return null;
    try {
      const parsed = listSchema.safeParse(JSON.parse(stored));
      if (!parsed.success) return null;
      return dedupeAndCap(parsed.data);
    } catch {
      return null;
    }
  }

  function notify() {
    for (const listener of listeners) {
      listener();
    }
  }

  function persist(next: readonly T[]) {
    void storage.write(JSON.stringify(next)).catch(() => {});
  }

  function recordVisit(value: T) {
    const result = entry.schema.safeParse(value);
    if (!result.success) return;
    const normalized = result.data;
    const head = order[0];
    if (head && entry.keyOf(head) === entry.keyOf(normalized)) {
      if (equal(head, normalized)) return;
      order = [normalized, ...order.slice(1)];
      notify();
      persist(order);
      return;
    }
    order = dedupeAndCap([normalized, ...order]);
    notify();
    persist(order);
  }

  function hydrate(): Promise<void> {
    if (hydrationPromise) return hydrationPromise;
    hydrationPromise = storage
      .read()
      .then((stored) => {
        const parsed = parseStoredOrder(stored);
        if (stored !== null && parsed === null) {
          if (order.length > 0) {
            persist(order);
          } else {
            void storage.clear().catch(() => {});
          }
          return undefined;
        }
        if (!parsed || parsed.length === 0) return;
        const hadPreHydrationVisits = order.length > 0;
        order = dedupeAndCap([...order, ...parsed]);
        if (hadPreHydrationVisits) {
          persist(order);
        }
        return undefined;
      })
      .catch(() => {})
      .finally(() => {
        hydrated = true;
        notify();
      });
    return hydrationPromise;
  }

  return {
    getOrder: () => order,
    recordVisit,
    hydrate,
    isHydrated: () => hydrated,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export function createWorkspaceMruStore(
  storage: WorkspaceMruStorage,
  options?: { maxEntries?: number },
): WorkspaceMruStore {
  return createMruStore(
    storage,
    {
      schema: WorkspaceMruEntrySchema,
      keyOf: (selection) => `${selection.serverId}:${selection.workspaceId}`,
    },
    options,
  );
}

/** Keyed by agent alone: a chat moved to another workspace replaces its old entry. */
export function createChatMruStore(
  storage: WorkspaceMruStorage,
  options?: { maxEntries?: number },
): MruStore<ChatVisit> {
  return createMruStore(
    storage,
    { schema: ChatMruEntrySchema, keyOf: (visit) => `${visit.serverId}:${visit.agentId}` },
    options,
  );
}
