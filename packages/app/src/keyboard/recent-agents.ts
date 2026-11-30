import type { FocusedAgent } from "@/plugins/focused-agent";

/**
 * Ctrl+Tab through recently focused agents, the way Ctrl+Tab walks tabs by recent use.
 *
 * The first Ctrl+Tab since Control went down snapshots the order and highlights the second agent;
 * more Tabs move the highlight on, Shift+Tab back, both wrapping. Nothing opens while you walk:
 * releasing Control opens the highlighted agent and moves it to the front, so the agents passed on
 * the way do not count as used. A, B, C, release, and Ctrl+Tab goes back to A, not B. The panel
 * appears only once Control has been held a moment, so a quick Ctrl+Tab just switches. Escape
 * closes the walk and changes nothing. Pressing Control again starts a new walk.
 */

const MAX_RECENT = 50;
/** The walk wraps within the agents the panel shows. */
export const MAX_WALK = 6;
const SHOW_AFTER_MS = 150;
// The agent a walk opened is current from release on, before the focused-agent publisher (an
// effect) catches up. Without this a second quick Ctrl+Tab starts on stale focus and reopens it.
const OPENED_GRACE_MS = 1000;

export interface RecentAgentsDeps {
  navigate(agent: FocusedAgent): void;
  /** Whether the agent can still be opened: loaded and not archived. */
  isAvailable(agent: FocusedAgent): boolean;
  /** Openable agents, most recent first; fills in after the ones this session has focused. */
  seed(): FocusedAgent[];
  /** Runs `run` after `ms`; the returned function cancels it. */
  schedule(run: () => void, ms: number): () => void;
  now(): number;
}

export interface RecentAgentsView {
  list: readonly FocusedAgent[];
  index: number;
  /** Control has been held long enough for the panel to show. */
  shown: boolean;
}

interface WalkKey {
  key: string;
  ctrlKey: boolean;
}

interface Walk {
  list: FocusedAgent[];
  index: number;
  shown: boolean;
  cancelShow: () => void;
}

const keyOf = (agent: FocusedAgent) => `${agent.serverId}:${agent.agentId}`;

export function createRecentAgents(deps: RecentAgentsDeps) {
  let order: FocusedAgent[] = [];
  let walk: Walk | null = null;
  let view: RecentAgentsView | null = null;
  let opened: { agent: FocusedAgent; at: number } | null = null;
  const listeners = new Set<() => void>();

  const publish = () => {
    view = walk ? { list: walk.list, index: walk.index, shown: walk.shown } : null;
    for (const listener of listeners) listener();
  };

  const touch = (agent: FocusedAgent) => {
    order = [agent, ...order.filter((entry) => keyOf(entry) !== keyOf(agent))].slice(0, MAX_RECENT);
  };

  const snapshot = () => {
    const list = order.filter(deps.isAvailable).slice(0, MAX_WALK);
    if (list.length >= MAX_WALK) return list;
    const seen = new Set(list.map(keyOf));
    for (const agent of deps.seed()) {
      if (list.length >= MAX_WALK) break;
      if (!seen.has(keyOf(agent))) list.push(agent);
    }
    return list;
  };

  const end = () => {
    if (!walk) return;
    walk.cancelShow();
    walk = null;
    publish();
  };

  const release = () => {
    if (!walk) return;
    const target = walk.list[walk.index];
    end();
    // Archived or removed while Control was held: open nothing.
    if (!deps.isAvailable(target)) return;
    touch(target);
    opened = { agent: target, at: deps.now() };
    deps.navigate(target);
  };

  const cancel = (): boolean => {
    if (!walk) return false;
    end();
    return true;
  };

  return {
    /** The focused agent changed. Feed it every publish; `null` (no agent in view) is ignored. */
    focused(agent: FocusedAgent | null) {
      if (!agent) return;
      // Somewhere else, some other way: drop the walk; that agent is the newest.
      cancel();
      touch(agent);
    },

    /** One Ctrl+Tab (1) or Ctrl+Shift+Tab (-1). Returns false when there is nowhere to go. */
    step(delta: 1 | -1, focused: FocusedAgent | null): boolean {
      if (!walk) {
        const current = opened && deps.now() - opened.at < OPENED_GRACE_MS ? opened.agent : focused;
        const list = snapshot();
        const startsOnFront = current !== null && list[0] && keyOf(list[0]) === keyOf(current);
        if (list.length < (startsOnFront ? 2 : 1)) return false;
        const started: Walk = {
          list,
          // Out of view of the front agent (settings, a terminal tab), the first step lands on it.
          index: startsOnFront || delta < 0 ? 0 : -1,
          shown: false,
          cancelShow: () => {},
        };
        started.cancelShow = deps.schedule(() => {
          started.shown = true;
          publish();
        }, SHOW_AFTER_MS);
        walk = started;
      }
      const count = walk.list.length;
      walk.index = (walk.index + delta + count) % count;
      publish();
      return true;
    },

    /**
     * Every key-down, before shortcuts resolve, with whether a Control key was already held. Escape
     * cancels the walk and is taken (true). A Control press with none held (its release was missed),
     * or any key without Control, ends the walk. Pressing the second Control key does not.
     */
    keyDown(event: WalkKey, controlWasHeld: boolean): boolean {
      if (!walk) return false;
      if (event.key === "Escape") return cancel();
      if (event.key === "Control" ? !controlWasHeld : !event.ctrlKey) release();
      return false;
    },

    /**
     * Every key-up. Letting go of the last Control key ends the walk; a Control key-up may still
     * carry its own flag, so it is judged by what is still held.
     */
    keyUp(event: WalkKey, controlHeld: boolean) {
      if (event.key === "Control" ? !controlHeld : !event.ctrlKey) release();
    },

    /** The window lost focus: Control's release will not arrive, and nothing opens. */
    cancel,

    isWalking: () => walk !== null,
    order: () => order,
    view: () => view,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
