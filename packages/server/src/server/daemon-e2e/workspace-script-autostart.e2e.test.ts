import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../test-utils/paseo-daemon.js";

const dirs: string[] = [];
const daemons: TestPaseoDaemon[] = [];
const clients: DaemonClient[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const daemon of daemons.splice(0)) {
    daemon.daemon.terminalManager.killAll();
    await daemon.close();
  }
  for (const dir of dirs.splice(0)) {
    await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
});

async function bootDaemon(
  paseoHomeRoot: string,
): Promise<{ daemon: TestPaseoDaemon; client: DaemonClient }> {
  const daemon = await createTestPaseoDaemon({ paseoHomeRoot, cleanup: false });
  daemons.push(daemon);
  dirs.push(daemon.staticDir);
  const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
  clients.push(client);
  await client.connect();
  return { daemon, client };
}

test("daemon boot starts autostart service scripts once, and leaves a surviving one alone", async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), "script-autostart-"));
  const paseoHomeRoot = await mkdtemp(path.join(tmpdir(), "script-autostart-home-"));
  dirs.push(cwd, paseoHomeRoot);
  const service = (name: string) =>
    `node -e "require('node:fs').appendFileSync('${name}.starts', 'x'); setInterval(() => {}, 60000)"`;
  await writeFile(
    path.join(cwd, "paseo.json"),
    JSON.stringify({
      scripts: {
        web: { type: "service", command: service("web"), autostart: true },
        manual: { type: "service", command: service("manual") },
      },
    }),
  );
  const starts = (name: string) =>
    readFile(path.join(cwd, `${name}.starts`), "utf8").then(
      (text) => text.length,
      () => 0,
    );

  const first = await bootDaemon(paseoHomeRoot);
  const opened = await first.client.openProject(cwd);
  expect(opened.error).toBeNull();
  const workspaceId = opened.workspace!.id;
  await first.daemon.daemon.stop();

  const second = await bootDaemon(paseoHomeRoot);
  const scripts = async (client: DaemonClient) =>
    Object.fromEntries(
      (await client.listWorkspaceScripts(workspaceId)).scripts.map((s) => [s.scriptName, s]),
    );
  await expect.poll(() => starts("web"), { timeout: 15_000 }).toBe(1);
  const web = (await scripts(second.client)).web;
  expect(web.lifecycle).toBe("running");
  expect((await scripts(second.client)).manual.lifecycle).not.toBe("running");

  // A restart that keeps terminals must not start a second copy next to the survivor.
  await second.daemon.daemon.stop({ keepTerminals: true });
  const third = await bootDaemon(paseoHomeRoot);
  // Stopping waits for the autostart pass, so after it nothing more can be launched.
  await third.daemon.daemon.stop({ keepTerminals: true });
  const fourth = await bootDaemon(paseoHomeRoot);
  const webTerminals = await fourth.daemon.daemon.terminalManager.getTerminals(cwd, {
    workspaceId,
  });
  expect(webTerminals.filter((t) => t.name === "web").map((t) => t.id)).toEqual([web.terminalId]);
  expect(await starts("web")).toBe(1);
  expect(await starts("manual")).toBe(0);
}, 90_000);
