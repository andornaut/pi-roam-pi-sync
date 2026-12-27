import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { watchFile } from "../changes.ts";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(
    folders
      .splice(0)
      .map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), "pi-sync-changes-"));
  folders.push(made);
  return made;
}

it("throws when the destination folder is missing", async () => {
  const root = await folder();
  assert.throws(
    () =>
      watchFile(
        join(root, "missing", "settings.json"),
        0,
        undefined,
        () => {},
        () => {},
      ),
    { code: "ENOENT" },
  );
});

it("reports an unexpected close once", async () => {
  const root = await folder();
  const path = join(root, "settings.json");
  await writeFile(path, "{}");
  const failed = Promise.withResolvers<true>();
  let failures = 0;
  const watcher = watchFile(
    path,
    0,
    undefined,
    () => {},
    () => {
      failures += 1;
      failed.resolve(true);
    },
  );
  watcher.close();
  await failed.promise;
  await delay(20);
  assert.equal(failures, 1);
});

it("does not report an intentional abort as a failure", async () => {
  const root = await folder();
  const path = join(root, "settings.json");
  await writeFile(path, "{}");
  const controller = new AbortController();
  let failures = 0;
  const watcher = watchFile(
    path,
    0,
    controller.signal,
    () => {},
    () => {
      failures += 1;
    },
  );
  controller.abort();
  await delay(20);
  watcher.close();
  assert.equal(failures, 0);
});

it("treats an unspecified filename as a possible change", async () => {
  const root = await folder();
  const path = join(root, "settings.json");
  await writeFile(path, "{}");
  const originalWatch = fs.watch;
  const watcher = new EventEmitter() as EventEmitter & { close: () => void };
  watcher.close = () => {};
  let listener: ((event: string, name: string | null) => void) | undefined;
  const fakeWatch = (...args: unknown[]) => {
    listener = args[2] as (event: string, name: string | null) => void;
    return watcher;
  };
  fs.watch = fakeWatch as typeof fs.watch;
  syncBuiltinESMExports();
  try {
    let changes = 0;
    const watched = watchFile(
      path,
      0,
      undefined,
      () => {
        changes += 1;
      },
      () => {},
    );
    listener?.("change", "other.json");
    await delay(20);
    assert.equal(changes, 0);
    listener?.("change", null);
    await delay(20);
    assert.equal(changes, 1);
    watched.close();
  } finally {
    // eslint-disable-next-line require-atomic-updates -- restore the process-wide watch after this controlled run
    fs.watch = originalWatch;
    syncBuiltinESMExports();
  }
});
