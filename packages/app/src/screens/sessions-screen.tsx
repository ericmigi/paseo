import { useMemo, useState, useCallback, useEffect, type ReactElement } from "react";
import { View, Text } from "react-native";
import { useIsFocused } from "expo-router/react-navigation";
import { router } from "expo-router";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { ChevronLeft, Import } from "lucide-react-native";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/shallow";
import type { TFunction } from "i18next";
import { MenuHeader } from "@/components/headers/menu-header";
import { Button } from "@/components/ui/button";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { AgentList } from "@/components/agent-list";
import { SearchField } from "@/components/ui/search-field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { HostFilter } from "@/components/hosts/host-filter";
import { ALL_HOSTS_OPTION_ID } from "@/components/hosts/host-picker";
import {
  type AgentHistoryHostError,
  agentNeedsAttention,
  overlayLiveAgentState,
  useAgentHistory,
} from "@/hooks/use-agent-history";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import type { AggregatedAgent } from "@/hooks/use-aggregated-agents";
import { useAllDirectoryDemand } from "@/hooks/use-directory-demand";
import { useImportSession } from "@/hooks/use-import-session";
import { useHardwareKeyboardPresent, useOverlayRegistration } from "@/keyboard";
import { useHosts } from "@/runtime/host-runtime";
import { useIsSidebarSelectionMode } from "@/sidebar-selection";
import { useSessionStore } from "@/stores/session-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { buildOpenProjectRoute } from "@/utils/host-routes";

/** Long enough that a typed word is one request, short enough to feel live. */
const SEARCH_DEBOUNCE_MS = 200;
const LIST_KEYS = ["ArrowUp", "ArrowDown", "Enter"] as const;

type SessionsFilter = "all" | "attention" | "archived";

/** Rows each filter keeps. History pages hold every chat, archived or not. */
const HISTORY_FILTERS: Record<SessionsFilter, (agent: AggregatedAgent) => boolean> = {
  // Also drop rows archived live while History is open.
  all: (agent) => !agent.archivedAt,
  attention: (agent) => !agent.archivedAt && agentNeedsAttention(agent),
  // ponytail: filtered client-side over loaded pages; a page with no archived chat shows Load
  // more instead of rows. Add a daemon archivedOnly filter if that gets tedious.
  archived: (agent) => Boolean(agent.archivedAt),
};

const sessionsHostOptionTestID = (serverId: string) => `sessions-host-filter-item-${serverId}`;

/**
 * A host that failed while others answered. Without this the list silently
 * under-reports, and under a query "No sessions match" becomes a claim the app
 * has no basis for.
 */
function SessionHostErrorsBanner({
  errors,
  t,
}: {
  errors: AgentHistoryHostError[];
  t: TFunction;
}): ReactElement {
  return (
    <View style={styles.errorsBannerWrap}>
      <View style={styles.errorsBanner} testID="sessions-host-errors">
        {errors.map((error) => (
          <Text key={error.serverId} style={styles.errorsBannerText}>
            {t("sessions.hostLoadFailed", { host: error.serverName })}
          </Text>
        ))}
      </View>
    </View>
  );
}

/** An empty list means something different once a query is narrowing it. */
function resolveEmptyText(input: {
  t: TFunction;
  isSearching: boolean;
  isAllHosts: boolean;
}): string {
  if (input.isSearching) return input.t("sessions.noMatches");
  if (input.isAllHosts) return input.t("sessions.empty");
  return "No sessions for this host";
}

/**
 * History rows with live status overlaid, narrowed by the filter. Holds directory demand so the
 * daemon keeps streaming agent state here, which compact layouts otherwise release.
 */
function useLiveHistoryRows(input: {
  agents: AggregatedAgent[];
  filter: SessionsFilter;
  historyServerId: string | null;
}): AggregatedAgent[] {
  const { agents, filter, historyServerId } = input;
  const hosts = useHosts();
  const serverIds = useMemo(
    () => (historyServerId ? [historyServerId] : hosts.map((host) => host.serverId)),
    [historyServerId, hosts],
  );
  useAllDirectoryDemand({ serverIds, enabled: true });
  // Live status from the daemon's directory, which every client receives: an agent you answer on
  // your phone stops asking for attention here too.
  const liveAgentsByServerId = useSessionStore(
    useShallow((state) =>
      Object.fromEntries(
        Object.entries(state.sessions).map(([serverId, session]) => [serverId, session.agents]),
      ),
    ),
  );
  const liveAgents = useMemo(
    () => overlayLiveAgentState(agents, liveAgentsByServerId),
    [agents, liveAgentsByServerId],
  );
  return useMemo(() => liveAgents.filter(HISTORY_FILTERS[filter]), [filter, liveAgents]);
}

interface HistoryListKeyboard {
  selectedAgentKey: string | undefined;
  /** Bumped by each arrow press, so only keyboard moves scroll the list. */
  scrollRequest: number;
}

/**
 * While the search field has focus and a hardware keyboard is attached, arrows move a highlighted
 * row and Enter opens it. Claiming the keys only then leaves Enter and arrows to every other
 * control, the soft keyboard, and sidebar select mode.
 */
function useHistoryListKeyboard(input: {
  agents: AggregatedAgent[];
  isSearchFocused: boolean;
  /** False while typed search text waits on the debounce, so Enter can't open a stale row. */
  isSearchSettled: boolean;
  resetKey: string;
}): HistoryListKeyboard {
  const { agents, isSearchFocused, isSearchSettled, resetKey } = input;
  const hasHardwareKeyboard = useHardwareKeyboardPresent();
  const isSidebarSelecting = useIsSidebarSelectionMode();
  const enabled = isSearchFocused && hasHardwareKeyboard && !isSidebarSelecting;
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [scrollRequest, setScrollRequest] = useState(0);
  useEffect(() => setSelectedIndex(0), [resetKey]);
  const clampedIndex = Math.min(selectedIndex, Math.max(agents.length - 1, 0));
  const selectedAgent = agents[clampedIndex];
  const active = enabled && agents.length > 0;

  useOverlayRegistration({
    active,
    layer: 0,
    keys: LIST_KEYS,
    manageFocus: false,
    onKeyDown: (event) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
        return false;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setSelectedIndex(Math.min(Math.max(clampedIndex + delta, 0), agents.length - 1));
        setScrollRequest((count) => count + 1);
        return true;
      }
      if (event.key === "Enter" && selectedAgent && isSearchSettled) {
        event.preventDefault();
        navigateToAgent({
          serverId: selectedAgent.serverId,
          agentId: selectedAgent.id,
          workspaceId: selectedAgent.workspaceId,
          pin: true,
        });
        return true;
      }
      return false;
    },
  });

  return {
    selectedAgentKey:
      active && selectedAgent ? `${selectedAgent.serverId}:${selectedAgent.id}` : undefined,
    scrollRequest,
  };
}

const FILTER_EMPTY_KEYS = {
  all: "sessions.empty",
  attention: "sessions.noAttention",
  archived: "sessions.noArchived",
} as const;

/**
 * A filter came up empty while history itself has sessions. Filters run over loaded pages, so
 * while older pages remain this offers Load more instead of a dead end.
 */
function SessionsFilterEmpty(input: {
  filter: SessionsFilter;
  isSearching: boolean;
  isReady: boolean;
  loadedCount: number;
  visibleCount: number;
  more: { hasMore: boolean; isLoadingMore: boolean; loadMore: () => void };
  onClearSearch: () => void;
  onShowAll: () => void;
}): ReactElement | null {
  const { t } = useTranslation();
  if (!input.isReady || input.loadedCount === 0 || input.visibleCount > 0) return null;
  const { hasMore, isLoadingMore, loadMore } = input.more;
  let action: ReactElement | null = null;
  if (hasMore) {
    action = (
      <Button variant="ghost" onPress={loadMore} disabled={isLoadingMore}>
        {isLoadingMore ? "Loading..." : t("sessions.actions.loadMore")}
      </Button>
    );
  } else if (input.isSearching) {
    action = (
      <Button variant="ghost" onPress={input.onClearSearch}>
        {t("sessions.actions.clearSearch")}
      </Button>
    );
  } else if (input.filter !== "all") {
    action = (
      <Button variant="ghost" onPress={input.onShowAll}>
        {t("sessions.filters.all")}
      </Button>
    );
  }
  return (
    <View style={styles.emptyContainer} testID={`sessions-empty-${input.filter}`}>
      <Text style={styles.emptyText}>
        {input.isSearching ? t("sessions.noMatches") : t(FILTER_EMPTY_KEYS[input.filter])}
      </Text>
      {action}
    </View>
  );
}

export function SessionsScreen() {
  const isFocused = useIsFocused();

  if (!isFocused) {
    return <View style={styles.container} />;
  }

  return <SessionsScreenContent />;
}

function SessionsScreenContent() {
  const { theme } = useUnistyles();
  const { t } = useTranslation();
  const importSession = useImportSession();
  const hosts = useHosts();
  const [selectedHost, setSelectedHost] = useState(ALL_HOSTS_OPTION_ID);
  const [searchInput, setSearchInput] = useState("");
  const search = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS).trim();
  const [filter, setFilter] = useState<SessionsFilter>("all");
  const hasHardwareKeyboard = useHardwareKeyboardPresent();
  const historyServerId = selectedHost === ALL_HOSTS_OPTION_ID ? null : selectedHost;
  const {
    agents,
    hasMore,
    isInitialLoad,
    isLoadingMore,
    isError,
    isSearchSupported,
    isSearchTruncated,
    hostErrors,
    loadMore,
    refreshAll,
  } = useAgentHistory({
    serverId: historyServerId,
    search,
  });
  const isSearching = isSearchSupported && search.length > 0;

  const visibleAgents = useLiveHistoryRows({ agents, filter, historyServerId });
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const { selectedAgentKey, scrollRequest } = useHistoryListKeyboard({
    agents: visibleAgents,
    isSearchFocused,
    isSearchSettled: searchInput.trim() === search,
    resetKey: `${filter}|${search}|${selectedHost}`,
  });

  useEffect(() => {
    if (
      selectedHost !== ALL_HOSTS_OPTION_ID &&
      !hosts.some((host) => host.serverId === selectedHost)
    ) {
      setSelectedHost(ALL_HOSTS_OPTION_ID);
    }
  }, [hosts, selectedHost]);

  const [isManualRefresh, setIsManualRefresh] = useState(false);

  const handleRefresh = useCallback(() => {
    setIsManualRefresh(true);
    void refreshAll().finally(() => setIsManualRefresh(false));
  }, [refreshAll]);

  // Searching filters the chronological history without changing its date buckets.
  const emptyText = resolveEmptyText({
    t,
    isSearching,
    isAllHosts: selectedHost === ALL_HOSTS_OPTION_ID,
  });
  const showHostFilter = hosts.length > 1;
  const showLoadError = isError && agents.length === 0;
  const filterOptions = useMemo(
    () => [
      { value: "all" as const, label: t("sessions.filters.all"), testID: "sessions-filter-all" },
      {
        value: "attention" as const,
        label: t("sessions.filters.attention"),
        testID: "sessions-filter-attention",
      },
      {
        value: "archived" as const,
        label: t("sessions.filters.archived"),
        testID: "sessions-filter-archived",
      },
    ],
    [t],
  );

  const handleBack = useCallback(() => {
    router.navigate(buildOpenProjectRoute());
  }, []);

  const handleClearSearch = useCallback(() => setSearchInput(""), []);
  const handleShowAll = useCallback(() => setFilter("all"), []);
  const filterMore = useMemo(
    () => ({ hasMore, isLoadingMore, loadMore }),
    [hasMore, isLoadingMore, loadMore],
  );

  const listFooterComponent = useMemo(() => {
    // COMPAT(historyPagination): old daemons return a truncated relevance page.
    // Added in v0.8.0; remove after 2027-03-16 once the daemon floor supports search pagination.
    if (isSearchTruncated) {
      return (
        <View style={styles.footer}>
          <Text style={styles.footerHint}>{t("sessions.tooManyMatches")}</Text>
        </View>
      );
    }
    if (!hasMore) {
      return null;
    }
    return (
      <View style={styles.footer}>
        <Button variant="ghost" onPress={loadMore} disabled={isLoadingMore}>
          {isLoadingMore ? "Loading..." : t("sessions.actions.loadMore")}
        </Button>
      </View>
    );
  }, [hasMore, isLoadingMore, isSearchTruncated, loadMore, t]);

  return (
    <View style={styles.container}>
      <MenuHeader title={t("sessions.title")} />
      <View style={styles.filterContainer}>
        {isSearchSupported ? (
          <View style={styles.searchWrap}>
            <SearchField
              value={searchInput}
              onChangeText={setSearchInput}
              placeholder={t("sessions.searchPlaceholder")}
              clearAccessibilityLabel={t("sessions.actions.clearSearch")}
              clearOnEscape
              autoFocus={hasHardwareKeyboard}
              onFocusChange={setIsSearchFocused}
              testID="sessions-search-input"
              clearTestID="sessions-search-clear"
            />
          </View>
        ) : null}
        <SegmentedControl
          value={filter}
          onValueChange={setFilter}
          options={filterOptions}
          testID="sessions-filter"
        />
        {showHostFilter ? (
          <HostFilter
            hosts={hosts}
            selectedHost={selectedHost}
            onSelectHost={setSelectedHost}
            triggerTestID="sessions-host-filter-trigger"
            hostOptionTestID={sessionsHostOptionTestID}
          />
        ) : null}
      </View>
      {hostErrors.length > 0 ? <SessionHostErrorsBanner errors={hostErrors} t={t} /> : null}
      {isInitialLoad ? (
        <View style={styles.loadingContainer}>
          <LoadingSpinner size="large" color={theme.colors.foregroundMuted} />
        </View>
      ) : null}
      {!isInitialLoad && showLoadError ? (
        <View style={styles.emptyContainer}>
          <Text style={styles.emptyText}>Unable to load sessions</Text>
          <Button variant="ghost" onPress={handleRefresh}>
            Try again
          </Button>
        </View>
      ) : null}
      <SessionsFilterEmpty
        filter={filter}
        isSearching={isSearching}
        more={filterMore}
        onClearSearch={handleClearSearch}
        isReady={!isInitialLoad && !showLoadError}
        loadedCount={agents.length}
        visibleCount={visibleAgents.length}
        onShowAll={handleShowAll}
      />
      {!isInitialLoad && !showLoadError && agents.length === 0 ? (
        <View style={styles.emptyContainer} testID="sessions-empty">
          <Text style={styles.emptyText}>{emptyText}</Text>
          {isSearching ? (
            <Button variant="ghost" onPress={handleClearSearch}>
              {t("sessions.actions.clearSearch")}
            </Button>
          ) : (
            <Button variant="ghost" leftIcon={ChevronLeft} onPress={handleBack}>
              Back
            </Button>
          )}
          <Button variant="ghost" leftIcon={Import} onPress={importSession.open}>
            {t("importSession.title")}
          </Button>
        </View>
      ) : null}
      {!isInitialLoad && !showLoadError && visibleAgents.length > 0 ? (
        <AgentList
          agents={visibleAgents}
          selectedAgentId={selectedAgentKey}
          scrollToSelectedRequest={scrollRequest}
          showCheckoutInfo={false}
          isRefreshing={isManualRefresh}
          onRefresh={handleRefresh}
          listFooterComponent={listFooterComponent}
          showHostColumn
          search={isSearching ? search : undefined}
        />
      ) : null}
      {importSession.sheet}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
  },
  // Wide enough to type in: on a narrow phone the filters wrap below it instead of squeezing it.
  searchWrap: {
    flexGrow: 1,
    flexBasis: 220,
    minWidth: 220,
  },
  filterContainer: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: {
      xs: theme.spacing[3],
      md: theme.spacing[6],
    },
    paddingTop: theme.spacing[4],
  },
  emptyContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
    gap: theme.spacing[6],
    padding: theme.spacing[6],
  },
  emptyText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  loadingContainer: {
    flex: 1,
    justifyContent: "center",
    alignItems: "center",
  },
  footer: {
    alignItems: "center",
    paddingVertical: theme.spacing[4],
  },
  footerHint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  errorsBannerWrap: {
    paddingHorizontal: {
      xs: theme.spacing[3],
      md: theme.spacing[6],
    },
    paddingTop: theme.spacing[3],
  },
  errorsBanner: {
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing[3],
    gap: theme.spacing[1],
  },
  errorsBannerText: {
    color: theme.colors.palette.red[300],
    fontSize: theme.fontSize.sm,
  },
}));
