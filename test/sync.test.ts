// The whole path on a real server: Pi Roam's settings, read as the server, written to Pi's file by the plugin. One
// server serves every case: each only reads.

import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, before, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { BACKGROUND_CONTEXT as context } from "@earendil-works/pi-roam/v1";
import { Things } from "@earendil-works/pi-roam/v1/server";
import {
  owner,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  type TestServer,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";

import { mergedSettings, type RoamSnapshot } from "../settings.ts";
import { readSnapshot } from "../snapshot.ts";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const SIBLINGS = ["pi-roam-model-filter", "pi-roam-context-autocompact"];

/**
 * Copies this plugin and the two it reads into `stage`, and answers their folders. Pi Roam refuses a plugin whose
 * folder holds other plugins, as this checkout's node_modules does.
 */
async function staged(stage: string): Promise<string[]> {
  const copy = async (from: string, name: string) => {
    const to = join(stage, name);
    await cp(from, to, {
      recursive: true,
      filter: (path) =>
        !/^(?:\.git|node_modules|test|tests)(?:\/|$)/.test(
          relative(from, path),
        ),
    });
    return to;
  };
  // The build takes a plugin's dependencies only from its own node_modules, and not through a link out of it.
  await cp(
    join(ROOT, "node_modules", "@andornaut"),
    join(stage, "pi-roam-pi-sync", "node_modules", "@andornaut"),
    { recursive: true },
  );
  return Promise.all([
    copy(ROOT, "pi-roam-pi-sync"),
    ...SIBLINGS.map((name) =>
      copy(join(ROOT, "node_modules", "@andornaut", name), name),
    ),
  ]);
}

// The check container's user has no passwd entry, and Pi Roam's server asks for its name at the start.
try {
  os.userInfo();
} catch {
  os.userInfo = (() => ({
    uid: process.getuid!(),
    gid: process.getgid!(),
    username: "check",
    homedir: os.homedir(),
    shell: null,
  })) as unknown as typeof os.userInfo;
  syncBuiltinESMExports();
}

let folder: string;
let server: TestServer | undefined;
let snapshot: RoamSnapshot;

const settings = async () =>
  JSON.parse(await readFile(join(folder, "settings.json"), "utf8"));

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "pi-sync-"));
  await writeFile(join(folder, "settings.json"), '{"theme":"dark"}');
  process.env.PI_CODING_AGENT_DIR = folder;
  const plugins = [
    ...(await staged(join(folder, "stage"))),
    TEST_MODEL_PROVIDER,
  ];
  const first = await testServer({ plugins }, context);
  server = first;
  const by = await owner(first, context);
  const workspace = await first.host.root(
    async (ctx) => (await ctx.get(Things, {})).pi({}, ctx),
    context,
  );
  await testModelProvider(first, { workspace, by }, context);
  // With a model provider from its beginning, the second start has something to write.
  server = await first.restart(context);
  snapshot = await server.host.root(readSnapshot, context);
});

after(async () => {
  delete process.env.PI_CODING_AGENT_DIR;
  await server?.close(context);
  await rm(folder, { force: true, recursive: true });
});

it("reads the offered models under the provider id their definitions carry", () => {
  assert.deepEqual(
    snapshot.models.map(({ model, provider }) => `${provider}/${model}`),
    ["faux/faux-1", "faux/faux-thinking"],
  );
});

it("reads the seeded thresholds and applies the seeded filters", () => {
  assert.deepEqual(snapshot.thresholds, {
    softTargetTokens: 512 * 1024,
    hardTargetTokens: 768 * 1024,
  });
  // The seeded allowlist names no faux model.
  assert.deepEqual(snapshot.visible, []);
});

it("writes Pi's file at its start and keeps the settings it does not own", async () => {
  const deadline = Date.now() + 20_000;
  const written = async (): Promise<Record<string, unknown>> => {
    const now = await settings();
    if (now.compaction !== undefined || Date.now() > deadline) {
      return now;
    }
    await delay(100);
    return written();
  };
  const now = await written();
  assert.equal(now.theme, "dark");
  assert.deepEqual(now, mergedSettings({ theme: "dark" }, snapshot));
  assert.ok(now.compaction);
});
