import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import type { ConfirmDialogInput } from "@/utils/confirm-dialog";
import { formatNextRun } from "@/utils/schedule-format";

// Archiving an agent completes every heartbeat aimed at it (server: completeForAgent), so they never fire again.
export function activeHeartbeatsForAgent(
  schedules: ScheduleSummary[],
  agentId: string,
): ScheduleSummary[] {
  return schedules.filter(
    (s) => s.status !== "completed" && s.target.type === "agent" && s.target.agentId === agentId,
  );
}

export function resolveArchiveWithHeartbeatsDialog(
  heartbeats: ScheduleSummary[],
): ConfirmDialogInput {
  const lines = heartbeats.map((s) => {
    const next = s.status === "paused" ? "paused" : formatNextRun(s.nextRunAt);
    return `• ${s.name ?? s.prompt.slice(0, 60)}${next ? ` (next run ${next})` : ""}`;
  });
  const count = heartbeats.length === 1 ? "1 heartbeat" : `${heartbeats.length} heartbeats`;
  return {
    title: "Cancel scheduled heartbeats?",
    message: `This chat has ${count}. Archiving it cancels ${heartbeats.length === 1 ? "it" : "them"} for good:\n\n${lines.join("\n")}`,
    confirmLabel: "Archive anyway",
    cancelLabel: "Keep chat",
    destructive: true,
  };
}

/** true: go ahead with the archive. A failed schedule lookup never blocks archiving. */
export async function confirmArchiveWithHeartbeats(
  input: { agentId: string },
  deps: {
    listSchedules: () => Promise<{ schedules: ScheduleSummary[] }>;
    confirm: (dialog: ConfirmDialogInput) => Promise<boolean>;
  },
): Promise<boolean> {
  let heartbeats: ScheduleSummary[];
  try {
    heartbeats = activeHeartbeatsForAgent((await deps.listSchedules()).schedules, input.agentId);
  } catch {
    return true;
  }
  return (
    heartbeats.length === 0 || (await deps.confirm(resolveArchiveWithHeartbeatsDialog(heartbeats)))
  );
}
