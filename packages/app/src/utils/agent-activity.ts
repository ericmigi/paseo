interface AgentActivityInput {
  createdAt: Date;
  lastUserMessageAt?: Date | null;
  lastSettledAt?: Date | null;
  attentionTimestamp?: Date | null;
}

/**
 * When the chat last moved: created, a message sent, a turn settled or attention raised. Reading
 * a chat changes none of these, so lists sorted by it do not reorder when you open one.
 */
export function agentActivityAt(agent: AgentActivityInput): Date {
  return new Date(
    Math.max(
      agent.createdAt.getTime(),
      agent.lastUserMessageAt?.getTime() ?? 0,
      agent.lastSettledAt?.getTime() ?? 0,
      agent.attentionTimestamp?.getTime() ?? 0,
    ),
  );
}
