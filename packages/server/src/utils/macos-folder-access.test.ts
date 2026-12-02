import { describe, expect, it } from "vitest";

import { createFolderAccessGate, type FolderAccessEvent } from "./macos-folder-access.js";

function controlledProbe() {
  const calls: string[] = [];
  let answer: (ok: boolean) => void = () => {};
  return {
    calls,
    answer: (ok: boolean) => answer(ok),
    probe: (folder: string) => {
      calls.push(folder);
      return new Promise<boolean>((done) => {
        answer = done;
      });
    },
  };
}

describe("folder access gate", () => {
  it("reads outside protected folders without probing", async () => {
    const control = controlledProbe();
    const gate = createFolderAccessGate({ platform: "darwin", home: "/Users/u", ...control });
    await expect(gate.canRead("/Users/u/dev/app")).resolves.toBe(true);
    expect(control.calls).toEqual([]);
  });

  it("does not gate other platforms", async () => {
    const control = controlledProbe();
    const gate = createFolderAccessGate({ platform: "linux", home: "/home/u", ...control });
    await expect(gate.canRead("/home/u/Downloads")).resolves.toBe(true);
    expect(control.calls).toEqual([]);
  });

  it("answers callers while the dialog is open, probes once, and announces it", async () => {
    const control = controlledProbe();
    const events: FolderAccessEvent[] = [];
    const gate = createFolderAccessGate({
      platform: "darwin",
      home: "/Users/u",
      probeWaitMs: 10,
      ...control,
    });
    gate.onAccessPrompt((event) => events.push(event));

    const results = await Promise.all([
      gate.canRead("/Users/u/Downloads"),
      gate.canRead("/Users/u/Downloads/repo/src"),
    ]);
    expect(results).toEqual([false, false]);
    expect(control.calls).toEqual(["/Users/u/Downloads"]);
    expect(events).toEqual([{ folder: "/Users/u/Downloads", state: "pending" }]);

    control.answer(true);
    await new Promise((settled) => setTimeout(settled, 0));
    await expect(gate.canRead("/Users/u/Downloads/x")).resolves.toBe(true);
    expect(events).toEqual([
      { folder: "/Users/u/Downloads", state: "pending" },
      { folder: "/Users/u/Downloads", state: "granted" },
    ]);
    expect(control.calls).toHaveLength(1);
  });

  it("treats each volume as its own folder", async () => {
    const control = controlledProbe();
    const gate = createFolderAccessGate({
      platform: "darwin",
      home: "/Users/u",
      probeWaitMs: 10,
      ...control,
    });
    await expect(gate.canRead("/Volumes/Backup/projects")).resolves.toBe(false);
    expect(control.calls).toEqual(["/Volumes/Backup"]);
  });

  it("skips at once while the dialog is open and recovers from a failed probe", async () => {
    let calls = 0;
    const gate = createFolderAccessGate({
      platform: "darwin",
      home: "/Users/u",
      probeWaitMs: 10,
      probe: () => {
        calls += 1;
        return calls === 1 ? new Promise<boolean>(() => {}) : Promise.reject(new Error("spawn"));
      },
    });
    await expect(gate.canRead("/Users/u/Desktop")).resolves.toBe(false);
    const started = Date.now();
    await expect(gate.canRead("/Users/u/Desktop/a")).resolves.toBe(false);
    expect(Date.now() - started).toBeLessThan(10);

    await expect(gate.canRead("/Users/u/Documents")).resolves.toBe(false);
    await expect(gate.canRead("/Users/u/Documents")).resolves.toBe(false);
    expect(calls).toBe(2);
  });
});
