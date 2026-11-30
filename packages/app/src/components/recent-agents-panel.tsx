import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { resolveAgentLabel } from "@/agent-presentation";
import { useRecentAgentsView } from "@/keyboard/recent-agents-instance";
import type { FocusedAgent } from "@/plugins/focused-agent";
import { useSessionStore } from "@/stores/session-store";
import { resolveWorkspaceMapKeyByIdentity } from "@/utils/workspace-identity";

interface CardLabels {
  title: string | null;
  workspace: string | null;
}

// Read at render: the panel is up for the moment Control is held, and each step re-renders it.
function readLabels({ serverId, agentId }: FocusedAgent): CardLabels {
  const session = useSessionStore.getState().sessions[serverId];
  const agent = session?.agents.get(agentId);
  if (!session || !agent) return { title: null, workspace: null };
  const key = agent.workspaceId
    ? resolveWorkspaceMapKeyByIdentity({
        workspaces: session.workspaces,
        workspaceId: agent.workspaceId,
      })
    : null;
  const workspace = key ? session.workspaces.get(key) : null;
  const project = workspace?.projectCustomName || workspace?.projectDisplayName;
  return {
    title: resolveAgentLabel(agent.title),
    workspace:
      workspace && project && project !== workspace.name
        ? `${project} · ${workspace.name}`
        : (workspace?.name ?? null),
  };
}

/** The Ctrl+Tab switcher: the walk's agents, most recent first, the highlighted one opens on release. */
export function RecentAgentsPanel() {
  const { t } = useTranslation();
  const view = useRecentAgentsView();
  if (!view?.shown) return null;
  return (
    <View style={styles.overlay}>
      <View style={styles.card}>
        {view.list.map((agent, index) => {
          const labels = readLabels(agent);
          const selected = index === view.index;
          return (
            <View
              key={`${agent.serverId}:${agent.agentId}`}
              style={[styles.item, selected && styles.itemSelected]}
            >
              <Text style={styles.title} numberOfLines={2}>
                {labels.title ?? t("workspace.tabs.fallback.newAgent")}
              </Text>
              {labels.workspace ? (
                <Text style={styles.workspace} numberOfLines={1}>
                  {labels.workspace}
                </Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  overlay: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[6],
    pointerEvents: "none",
    zIndex: 9000,
  },
  card: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.xl,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    ...theme.shadow.lg,
  },
  item: {
    width: 176,
    minHeight: 88,
    justifyContent: "space-between",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
  },
  itemSelected: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface2,
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.normal,
  },
  workspace: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
}));
