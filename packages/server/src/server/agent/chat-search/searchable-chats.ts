import { getParentAddressFromLabels } from "@getpaseo/protocol/agent-labels";
import type { StoredAgentRecord } from "../agent-storage.js";

type ChatRecord = Pick<
  StoredAgentRecord,
  "id" | "workspaceId" | "labels" | "internal" | "archivedAt"
>;

/** The chats a person can find and open, archived ones included. */
export function searchableChats<T extends ChatRecord>(
  records: readonly T[],
  serverId: string | undefined,
): T[] {
  const workspaceByAgent = new Map(records.map((record) => [record.id, record.workspaceId]));
  // Subagents are read through their parent, unless they work in a workspace of their own.
  // The app's isWorkspaceRootAgent draws the same line.
  const isSubagent = (record: T): boolean => {
    const parent = getParentAddressFromLabels(record.labels, serverId ?? "");
    if (!parent || parent.serverId !== (serverId ?? "")) return false;
    const parentWorkspace = workspaceByAgent.get(parent.agentId);
    return !parentWorkspace || !record.workspaceId || parentWorkspace === record.workspaceId;
  };
  return records.filter(
    (record) =>
      !record.internal &&
      // An archived chat opens in its workspace; without one there is nothing to open.
      (!record.archivedAt || Boolean(record.workspaceId)) &&
      !isSubagent(record),
  );
}
