import type { ScheduleSummary } from "@getpaseo/protocol/schedule/types";
import { describe, expect, it } from "vitest";
import {
  activeHeartbeatsForAgent,
  confirmArchiveWithHeartbeats,
} from "./archive-heartbeat-warning";

const AGENT = "7ce009ed-9e36-468a-aa56-7c41ce061fee";
const OTHER = "11111111-1111-4111-8111-111111111111";

function schedule(overrides: Partial<ScheduleSummary>): ScheduleSummary {
  return {
    id: "s1",
    name: "Noonaco check",
    prompt: "check the noonaco holds",
    cadence: { type: "cron", expression: "0 9 * * *" },
    target: { type: "agent", agentId: AGENT },
    status: "active",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    nextRunAt: "2099-01-01T00:00:00.000Z",
    lastRunAt: null,
    pausedAt: null,
    expiresAt: null,
    maxRuns: 1,
    ...overrides,
  };
}

describe("archive heartbeat warning", () => {
  it("counts only live heartbeats aimed at this agent", () => {
    const list = [
      schedule({ id: "mine" }),
      schedule({ id: "paused", status: "paused" }),
      schedule({ id: "done", status: "completed" }),
      schedule({ id: "other", target: { type: "agent", agentId: OTHER } }),
      schedule({
        id: "new-agent",
        target: { type: "new-agent", config: { provider: "claude", cwd: "/repo" } },
      }),
    ];
    expect(activeHeartbeatsForAgent(list, AGENT).map((s) => s.id)).toEqual(["mine", "paused"]);
  });

  it("asks before archiving a chat with a heartbeat, and respects Keep chat", async () => {
    const asked: string[] = [];
    const go = await confirmArchiveWithHeartbeats(
      { agentId: AGENT },
      {
        listSchedules: async () => ({ schedules: [schedule({})] }),
        confirm: async (d) => {
          asked.push(d.message);
          return false;
        },
      },
    );
    expect(go).toBe(false);
    expect(asked[0]).toContain("Noonaco check");
  });

  it("archives without asking when there is no heartbeat, or the lookup fails", async () => {
    const confirm = async () => {
      throw new Error("should not ask");
    };
    expect(
      await confirmArchiveWithHeartbeats(
        { agentId: AGENT },
        { listSchedules: async () => ({ schedules: [] }), confirm },
      ),
    ).toBe(true);
    expect(
      await confirmArchiveWithHeartbeats(
        { agentId: AGENT },
        {
          listSchedules: async () => {
            throw new Error("offline");
          },
          confirm,
        },
      ),
    ).toBe(true);
  });
});
