import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { CommandCenterResultRow } from "@/command-center/command-center";
import { getCommandCenterListMetrics } from "@/command-center/list-metrics";
import type { CommandCenterAgentResult, CommandCenterResult } from "@/command-center/results";
import { SidebarSectionHeader } from "@/components/sidebar/sidebar-section-header";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { useRecentChats, type RecentChat } from "@/workspace-switcher/recent-chats";

const RECENT_AGENT_ROWS = 10;

function toResult(chat: RecentChat, onNavigate?: () => void): CommandCenterAgentResult {
  const agent = useSessionStore.getState().sessions[chat.serverId]?.agents.get(chat.agentId);
  return {
    kind: "agent",
    id: `agent:${chat.chatKey}`,
    serverId: chat.serverId,
    agentId: chat.agentId,
    provider: agent?.provider ?? "",
    title: chat.chatTitle,
    subtitle: chat.title,
    activityAt: chat.activityAt ?? new Date(0),
    needsYou: false,
    background: chat.background,
    run: () => {
      onNavigate?.();
      navigateToWorkspace({
        serverId: chat.serverId,
        workspaceId: chat.workspaceId,
        target: { kind: "agent", agentId: chat.agentId },
      });
    },
  };
}

function runResult(result: CommandCenterResult) {
  result.run?.();
}

/**
 * The chats opened last, above the workspace list, so a phone or tablet can hop between chats
 * the way Ctrl+Tab does on a keyboard. Same list as the switcher, drawn with Command Center's
 * agent row so both change together.
 */
function SidebarRecentAgentsView({
  active,
  onNavigate,
  baseFontSize,
}: {
  /** The drawer is open; a closed one keeps its rows without recomputing them. */
  active: boolean;
  onNavigate?: () => void;
  baseFontSize: number;
}) {
  // Same row height as Command Center's compact list, so the font size setting scales both.
  const rowHeight = useMemo(
    () => getCommandCenterListMetrics(baseFontSize, true).twoLineRow,
    [baseFontSize],
  );
  const { t } = useTranslation();
  const chats = useRecentChats(RECENT_AGENT_ROWS, active);
  const results = useMemo(
    () => chats.map((chat) => toResult(chat, onNavigate)),
    [chats, onNavigate],
  );
  const [collapsed, setCollapsed] = useState(false);
  const toggle = useCallback(() => setCollapsed((value) => !value), []);

  if (results.length === 0) return null;
  return (
    <View testID="sidebar-recent-agents" style={styles.section}>
      <SidebarSectionHeader
        title={t("shell.commandCenter.recentAgents")}
        collapsed={collapsed}
        onToggle={toggle}
        ruled={false}
        testID="sidebar-recent-agents-header"
      />
      {collapsed
        ? null
        : results.map((result) => (
            <CommandCenterResultRow
              key={result.id}
              result={result}
              height={rowHeight}
              onSelect={runResult}
            />
          ))}
    </View>
  );
}

export const SidebarRecentAgents = withUnistyles(SidebarRecentAgentsView, (theme) => ({
  baseFontSize: theme.fontSize.base,
}));

// Leading content sits outside the list's row padding; match it so header and rows line up.
const styles = StyleSheet.create((theme) => ({
  section: {
    paddingHorizontal: theme.spacing[2],
  },
}));
