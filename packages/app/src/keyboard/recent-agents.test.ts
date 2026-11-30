import { describe, expect, it } from "vitest";
import { createRecentAgents, MAX_WALK } from "./recent-agents";

const agent = (agentId: string) => ({ serverId: "s", agentId });
const [A, B, C, D] = ["a", "b", "c", "d"].map(agent);
const ctrl = (key: string) => ({ key, ctrlKey: true });
const plain = (key: string) => ({ key, ctrlKey: false });

function setup(initial: string[] = ["d", "c", "b", "a"], seeded: string[] = []) {
  const opened: string[] = [];
  const unavailable = new Set<string>();
  let pendingShow: (() => void) | null = null;
  let clock = 0;
  const recent = createRecentAgents({
    navigate: (target) => opened.push(target.agentId),
    isAvailable: (target) => !unavailable.has(target.agentId),
    seed: () => seeded.map(agent),
    schedule: (run) => {
      pendingShow = run;
      return () => {
        pendingShow = null;
      };
    },
    now: () => clock,
  });
  // Focused oldest first, so the last one is in front.
  for (const id of initial) recent.focused(agent(id));
  const order = () => recent.order().map((entry) => entry.agentId);
  const highlighted = () => {
    const view = recent.view();
    return view ? view.list[view.index].agentId : null;
  };
  /** Control let go. */
  const letGo = () => recent.keyUp(plain("Control"), false);
  /** Control held past the panel delay. */
  const hold = () => pendingShow?.();
  const later = () => {
    clock += 5000;
  };
  return { recent, opened, unavailable, order, highlighted, letGo, hold, later };
}

describe("recent agents", () => {
  it("walks most recent first, wrapping, opening only the stop on release", () => {
    const { recent, opened, order, highlighted, letGo } = setup();
    recent.step(1, A);
    recent.step(1, A);
    expect(highlighted()).toBe("c");
    expect(opened).toEqual([]);
    letGo();
    expect(opened).toEqual(["c"]);
    expect(order()).toEqual(["c", "a", "b", "d"]);
    expect(recent.view()).toBeNull();
  });

  it("a quick Ctrl+Tab and release toggles between the last two", () => {
    const { recent, opened, letGo } = setup();
    recent.step(1, A);
    letGo();
    recent.focused(B); // the navigation landing
    recent.step(1, B);
    letGo();
    expect(opened).toEqual(["b", "a"]);
  });

  it("shows the panel only once Control has been held", () => {
    const { recent, hold, letGo } = setup();
    recent.step(1, A);
    expect(recent.view()?.shown).toBe(false);
    hold();
    expect(recent.view()?.shown).toBe(true);
    letGo();
    expect(recent.view()).toBeNull();
  });

  it("a release before the delay never shows the panel", () => {
    const { recent, hold, letGo } = setup();
    recent.step(1, A);
    letGo();
    hold();
    expect(recent.view()).toBeNull();
  });

  it("Shift steps back from the front to the oldest", () => {
    const { recent, highlighted } = setup();
    recent.step(-1, A);
    expect(highlighted()).toBe("d");
    recent.step(-1, A);
    expect(highlighted()).toBe("c");
  });

  it("keeps the walk to the agents the panel shows", () => {
    const ids = Array.from({ length: MAX_WALK + 2 }, (_, i) => `x${i}`);
    const { recent } = setup(ids.toReversed());
    recent.step(1, agent("x0"));
    expect(recent.view()?.list).toHaveLength(MAX_WALK);
  });

  it("skips unavailable agents and needs somewhere to go", () => {
    const { recent, unavailable, highlighted } = setup(["b", "a"]);
    unavailable.add("b");
    expect(recent.step(1, A)).toBe(false);
    unavailable.clear();
    expect(recent.step(1, A)).toBe(true);
    expect(highlighted()).toBe("b");
  });

  it("out of an agent's view, the first step lands on the front agent", () => {
    const { recent, highlighted, letGo } = setup();
    recent.step(1, null);
    expect(highlighted()).toBe("a");
    letGo();
    recent.step(-1, null);
    expect(highlighted()).toBe("d");
  });

  it("after a restart, agents nobody focused yet fill in by recency", () => {
    const { recent, highlighted } = setup(["a"], ["c", "a", "b"]);
    recent.step(1, A);
    expect(highlighted()).toBe("c");
    recent.step(1, A);
    expect(highlighted()).toBe("b");
  });

  it("focusing an agent some other way drops the walk", () => {
    const { recent, opened, order } = setup();
    recent.step(1, A);
    recent.focused(D);
    expect(recent.isWalking()).toBe(false);
    expect(opened).toEqual([]);
    expect(order()).toEqual(["d", "a", "b", "c"]);
  });

  describe("keys", () => {
    it("Tab and Shift going up keep the walk; letting go of Control ends it", () => {
      const { recent, opened } = setup();
      recent.step(1, A);
      recent.keyUp(ctrl("Tab"), true);
      recent.keyDown(ctrl("Shift"), true);
      recent.step(-1, A);
      recent.keyUp(ctrl("Shift"), true);
      expect(recent.isWalking()).toBe(true);
      // A Control key-up can still carry its own flag; what counts is whether one is still held.
      recent.keyUp(ctrl("Control"), false);
      expect(recent.isWalking()).toBe(false);
      expect(opened).toEqual(["a"]);
    });

    it("the other Control key still held keeps the walk going", () => {
      const { recent } = setup();
      recent.step(1, A);
      recent.keyUp(plain("Control"), true);
      expect(recent.isWalking()).toBe(true);
    });

    it("a fresh Control press ends a walk whose release was lost and starts anew", () => {
      const { recent, opened, highlighted } = setup();
      recent.step(1, A);
      recent.step(1, A);
      recent.keyDown(ctrl("Control"), false);
      expect(opened).toEqual(["c"]);
      recent.step(1, C);
      expect(highlighted()).toBe("a");
    });

    it("a key without Control means the release was missed", () => {
      const { recent, opened } = setup();
      recent.step(1, A);
      expect(recent.keyDown(plain("j"), false)).toBe(false);
      expect(opened).toEqual(["b"]);
    });

    it("Escape is taken only mid-walk, and opens nothing", () => {
      const { recent, opened, order } = setup();
      expect(recent.keyDown(ctrl("Escape"), true)).toBe(false);
      recent.step(1, A);
      expect(recent.keyDown(ctrl("Escape"), true)).toBe(true);
      expect(recent.view()).toBeNull();
      expect(opened).toEqual([]);
      expect(order()).toEqual(["a", "b", "c", "d"]);
    });

    it("losing window focus cancels without opening", () => {
      const { recent, opened } = setup();
      recent.step(1, A);
      recent.cancel();
      expect(opened).toEqual([]);
    });

    it("pressing the second Control key keeps the walk going", () => {
      const { recent, opened } = setup();
      recent.step(1, A);
      recent.keyDown(ctrl("Control"), true);
      expect(recent.isWalking()).toBe(true);
      expect(opened).toEqual([]);
    });
  });

  it("an agent archived during the walk is not opened", () => {
    const { recent, opened, unavailable, order, letGo } = setup();
    recent.step(1, A);
    unavailable.add("b");
    letGo();
    expect(opened).toEqual([]);
    expect(order()).toEqual(["a", "b", "c", "d"]);
  });

  it("a second quick switch starts from the agent just opened, before focus catches up", () => {
    const { recent, opened, letGo, later } = setup();
    recent.step(1, A);
    letGo();
    recent.step(1, A); // focus still reports A
    letGo();
    expect(opened).toEqual(["b", "a"]);
    later();
    recent.step(1, A); // focus is current again
    letGo();
    expect(opened).toEqual(["b", "a", "b"]);
  });
});
