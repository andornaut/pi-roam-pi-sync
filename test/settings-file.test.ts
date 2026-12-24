import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  utimes,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";

import { changeSettings, settingsPath } from "../settings-file.ts";

let folder: string;
let path: string;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "pi-sync-"));
  path = join(folder, "settings.json");
});

afterEach(() => rm(folder, { force: true, recursive: true }));

it("finds the file where Pi does", () => {
  assert.equal(
    settingsPath({}),
    join(homedir(), ".pi", "agent", "settings.json"),
  );
  assert.equal(settingsPath({ PI_CODING_AGENT_DIR: folder }), path);
});

it("prefers the configured directory and keeps the environment fallback", () => {
  const configured = join(folder, "configured");
  assert.equal(
    settingsPath({ PI_CODING_AGENT_DIR: folder }, ` ${configured} `),
    join(configured, "settings.json"),
  );
  assert.equal(settingsPath({ PI_CODING_AGENT_DIR: folder }, "  "), path);
  assert.equal(
    settingsPath({}, "~/agent"),
    join(homedir(), "agent", "settings.json"),
  );
});

it("writes a change and gives the lock back", async () => {
  await writeFile(path, "old");
  assert.equal(await changeSettings(path, (text) => `${text} new`), true);
  assert.equal(await readFile(path, "utf8"), "old new");
  assert.deepEqual(await readdir(folder), ["settings.json"]);
});

it("leaves a missing file missing", async () => {
  assert.equal(await changeSettings(path, () => "new"), false);
  assert.deepEqual(await readdir(folder), []);
});

it("waits for Pi's lock and changes the text Pi wrote meanwhile", async () => {
  await writeFile(path, "old");
  await mkdir(`${path}.lock`);
  const changed = changeSettings(path, (text) => `${text} new`);
  await writeFile(path, "from pi");
  await rm(`${path}.lock`, { recursive: true });
  assert.equal(await changed, true);
  assert.equal(await readFile(path, "utf8"), "from pi new");
});

it("takes over a lock left behind", async () => {
  await writeFile(path, "old");
  await mkdir(`${path}.lock`);
  const past = new Date(Date.now() - 60_000);
  await utimes(`${path}.lock`, past, past);
  assert.equal(await changeSettings(path, () => "new"), true);
  assert.deepEqual(await readdir(folder), ["settings.json"]);
});

it("gives the lock back when the change throws", async () => {
  await writeFile(path, "old");
  let calls = 0;
  await assert.rejects(
    changeSettings(path, () => {
      calls++;
      if (calls === 2) {
        throw new Error("refused");
      }
      return "new";
    }),
    /refused/,
  );
  assert.equal(await readFile(path, "utf8"), "old");
  assert.deepEqual(await readdir(folder), ["settings.json"]);
});
