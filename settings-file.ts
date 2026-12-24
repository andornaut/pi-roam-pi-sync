// Pi's settings.json, changed under the lock Pi itself takes: the folder `settings.json.lock` (proper-lockfile).

import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

/** Expand the same leading tilde forms Pi accepts for its agent directory. */
function expandTilde(path: string): string {
  if (path === "~") {
    return homedir();
  }
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

const LOCK_TRIES = 40;
const LOCK_WAIT_MS = 50;
/** The age at which proper-lockfile takes a lock as left behind. */
const LOCK_STALE_MS = 10_000;

const hasCode = (error: unknown, code: string) =>
  error instanceof Error && "code" in error && error.code === code;

/** Pi's agent directory: a configured directory, then `PI_CODING_AGENT_DIR`, else `~/.pi/agent`. */
export function agentDirectory(
  env: NodeJS.ProcessEnv = process.env,
  agentDir?: string,
): string {
  const configured = agentDir?.trim();
  const folder =
    configured || env.PI_CODING_AGENT_DIR || join(homedir(), ".pi", "agent");
  return expandTilde(folder);
}

/** Pi's settings file in its agent directory. */
export function settingsPath(
  env: NodeJS.ProcessEnv = process.env,
  agentDir?: string,
): string {
  return join(agentDirectory(env, agentDir), "settings.json");
}

export async function takeLock(
  lock: string,
  triesLeft = LOCK_TRIES,
): Promise<void> {
  try {
    await mkdir(lock);
    return;
  } catch (error) {
    if (!hasCode(error, "EEXIST")) {
      throw error;
    }
  }
  if (triesLeft === 0) {
    throw new Error("Pi's settings.json stays locked by another process");
  }
  const held = await stat(lock).catch(() => undefined);
  if (held !== undefined && Date.now() - held.mtimeMs > LOCK_STALE_MS) {
    await rm(lock, { force: true, recursive: true });
  } else {
    await delay(LOCK_WAIT_MS);
  }
  await takeLock(lock, triesLeft - 1);
}

/**
 * Writes what `change` makes of the file's text (none: nothing). Answers whether it wrote. A missing file is left
 * missing: Pi writes it at its first start, so without one there is no Pi to configure.
 */
export async function changeSettings(
  path: string,
  change: (text: string) => string | undefined,
): Promise<boolean> {
  const read = () =>
    readFile(path, "utf8").catch((error: unknown) => {
      if (hasCode(error, "ENOENT")) {
        return undefined;
      }
      throw error;
    });
  // Most checks change nothing, so they take no lock.
  const seen = await read();
  if (seen === undefined || change(seen) === undefined) {
    return false;
  }
  const lock = `${path}.lock`;
  await takeLock(lock);
  try {
    const text = await read();
    const next = text === undefined ? undefined : change(text);
    if (next === undefined) {
      return false;
    }
    await writeFile(path, next, "utf8");
    return true;
  } finally {
    await rm(lock, { force: true, recursive: true });
  }
}
