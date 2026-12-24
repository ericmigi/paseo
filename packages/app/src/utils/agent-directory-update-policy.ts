import equal from "fast-deep-equal";
import type { AgentMetric, AgentUsage } from "@getpaseo/protocol/agent-types";

interface AgentUpdateValue {
  updatedAt: Date | string;
  lastUsage?: AgentUsage;
  sessionMetrics?: AgentMetric[];
  lastViewedAt?: Date | string | null;
}

// The daemon reports these without bumping `updatedAt`, so a stale upsert can still carry the
// newest value.
const FIELDS_UPDATED_IN_PLACE = ["lastUsage", "sessionMetrics"] as const;

function timestamp(value: Date | string): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/** A view time is recorded without bumping `updatedAt` either, so the later one always wins. */
function laterViewedAt<T extends AgentUpdateValue>(left: T, right: T): T["lastViewedAt"] {
  if (!left.lastViewedAt) return right.lastViewedAt;
  if (!right.lastViewedAt) return left.lastViewedAt;
  return timestamp(left.lastViewedAt) >= timestamp(right.lastViewedAt)
    ? left.lastViewedAt
    : right.lastViewedAt;
}

export function acceptAgentDirectoryUpdate<T extends AgentUpdateValue>(
  current: T | undefined,
  incoming: T,
): T {
  if (!current) return incoming;
  const lastViewedAt = laterViewedAt(current, incoming);
  if (timestamp(incoming.updatedAt) >= timestamp(current.updatedAt)) {
    return lastViewedAt === incoming.lastViewedAt ? incoming : { ...incoming, lastViewedAt };
  }
  const newer = FIELDS_UPDATED_IN_PLACE.filter(
    (field) => incoming[field] !== undefined && !equal(incoming[field], current[field]),
  );
  if (newer.length === 0 && lastViewedAt === current.lastViewedAt) return current;
  return {
    ...current,
    ...Object.fromEntries(newer.map((field) => [field, incoming[field]])),
    lastViewedAt,
  };
}
