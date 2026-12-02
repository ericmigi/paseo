import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

/**
 * macOS asks the user before an app reads Desktop, Documents, Downloads, iCloud Drive,
 * cloud storage or removable volumes. Until the dialog is answered, every read blocks.
 * In the daemon a blocked fs call parks a libuv threadpool thread, and once the four
 * threads are parked every fs call and DNS lookup in the daemon waits: relay, agents,
 * plugins, all of it. So in-process reads of these folders wait until a child process
 * has listed the folder; a child that blocks on the dialog blocks only itself.
 */

export type FolderAccessState = "pending" | "granted" | "denied";
export interface FolderAccessEvent {
  folder: string;
  state: FolderAccessState;
}

/** Resolves true when the folder could be listed, false on any failure. */
export type FolderProbe = (folder: string) => Promise<boolean>;

const PROBE_WAIT_MS = 2_000;
const DENIED_RETRY_MS = 60_000;

export function createFolderAccessGate(options: {
  platform?: NodeJS.Platform;
  home?: string;
  probe?: FolderProbe;
  probeWaitMs?: number;
}) {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? homedir();
  const probe = options.probe ?? listFolderInChildProcess;
  const probeWaitMs = options.probeWaitMs ?? PROBE_WAIT_MS;
  const protectedRoots = ["Desktop", "Documents", "Downloads"]
    .map((name) => join(home, name))
    .concat(join(home, "Library", "Mobile Documents"), join(home, "Library", "CloudStorage"));
  const granted = new Set<string>();
  const deniedAt = new Map<string, number>();
  const inFlight = new Map<string, Promise<boolean>>();
  // Folders whose dialog is open: callers skip them at once instead of waiting again.
  const dialogOpen = new Set<string>();
  const listeners = new Set<(event: FolderAccessEvent) => void>();

  function protectedFolderOf(target: string): string | null {
    if (platform !== "darwin") return null;
    const path = resolve(target);
    // ponytail: a parent of these folders (e.g. ~) is not gated; a recursive read from ~ can still block.
    for (const root of protectedRoots) {
      if (path === root || path.startsWith(root + sep)) return root;
    }
    const volume = /^\/Volumes\/[^/]+/.exec(path);
    return volume ? volume[0] : null;
  }

  function emit(folder: string, state: FolderAccessState): void {
    for (const listener of listeners) listener({ folder, state });
  }

  function startProbe(folder: string): Promise<boolean> {
    const result = probe(folder)
      .catch(() => false)
      .then((ok) => {
        inFlight.delete(folder);
        dialogOpen.delete(folder);
        if (ok) {
          granted.add(folder);
          deniedAt.delete(folder);
        } else {
          deniedAt.set(folder, Date.now());
        }
        return ok;
      });
    inFlight.set(folder, result);
    return result;
  }

  /** True when in-process reads of `target` cannot block on a macOS privacy dialog. */
  async function canRead(target: string): Promise<boolean> {
    const folder = protectedFolderOf(target);
    if (!folder || granted.has(folder)) return true;
    const denied = deniedAt.get(folder);
    if (denied !== undefined && Date.now() - denied < DENIED_RETRY_MS) return false;
    if (dialogOpen.has(folder)) return false;
    let probing = inFlight.get(folder);
    if (!probing) {
      probing = startProbe(folder);
      let announced = false;
      const timer = setTimeout(() => {
        announced = true;
        dialogOpen.add(folder);
        emit(folder, "pending");
      }, probeWaitMs);
      void probing.then((ok) => {
        clearTimeout(timer);
        if (announced) emit(folder, ok ? "granted" : "denied");
        return ok;
      });
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        probing,
        new Promise<boolean>((done) => {
          timer = setTimeout(() => done(false), probeWaitMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    canRead,
    onAccessPrompt(listener: (event: FolderAccessEvent) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// The child is never killed: it keeps the dialog's request alive, and its exit after the
// user answers is what marks the folder readable.
function listFolderInChildProcess(folder: string): Promise<boolean> {
  return new Promise((done) => {
    const child = spawn("/bin/ls", ["-1", folder], { stdio: "ignore" });
    child.once("error", () => done(false));
    child.once("exit", (code) => done(code === 0));
  });
}

export const folderAccess = createFolderAccessGate({});
