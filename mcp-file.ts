// Atomic, mode-preserving mcp.json changes. Errors are value-free so file contents cannot reach a log.
import { randomUUID } from "node:crypto";
import { lstat, open, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { agentDirectory, takeLock } from "./settings-file.ts";

export type McpFileChange<T> = {
  readonly text: string | undefined;
  readonly value: T;
};

/** A value-free file failure. */
export class McpFileError extends Error {
  readonly operation: "read" | "write";

  constructor(operation: "read" | "write") {
    super(`MCP file ${operation} failed`);
    this.name = "McpFileError";
    this.operation = operation;
  }
}

/** A final-component symlink, reported without its target or any file value. */
export class McpSymlinkError extends Error {
  constructor() {
    super("MCP file is a symlink");
    this.name = "McpSymlinkError";
  }
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "ENOENT"
  );
}

async function readText(path: string): Promise<string | undefined> {
  try {
    const current = await lstat(path);
    if (current.isSymbolicLink()) {
      throw new McpSymlinkError();
    }
    return await readFile(path, "utf8");
  } catch (error) {
    if (error instanceof McpSymlinkError) {
      throw error;
    }
    if (isMissing(error)) {
      return undefined;
    }
    throw new McpFileError("read");
  }
}

async function writeAtomic(path: string, text: string): Promise<void> {
  const temporary = join(
    dirname(path),
    `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`,
  );
  let handle: Awaited<ReturnType<typeof open>> | undefined;
  try {
    const current = await lstat(path).catch((error: unknown) => {
      if (isMissing(error)) {
        return undefined;
      }
      throw new McpFileError("write");
    });
    if (current?.isSymbolicLink()) {
      throw new McpSymlinkError();
    }
    const mode = current === undefined ? 0o600 : current.mode & 0o777;
    handle = await open(temporary, "wx", mode);
    await handle.chmod(mode);
    await handle.writeFile(text, "utf8");
    await handle.sync();
    await handle.close();
    handle = undefined;
    const beforeRename = await lstat(path).catch((error: unknown) => {
      if (isMissing(error)) {
        return undefined;
      }
      throw new McpFileError("write");
    });
    if (beforeRename?.isSymbolicLink()) {
      throw new McpSymlinkError();
    }
    await rename(temporary, path);
  } catch (error) {
    await handle?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
    if (error instanceof McpSymlinkError) {
      throw error;
    }
    throw new McpFileError("write");
  }
}

/** Pi's mcp.json in the same selected agent directory as settings.json. */
export function mcpPath(
  env: NodeJS.ProcessEnv = process.env,
  agentDir?: string,
): string {
  return join(agentDirectory(env, agentDir), "mcp.json");
}

/**
 * Re-read under Pi's lock and apply one change. Undefined from `change` aborts without a write or a result.
 * The callback's text is written atomically only when it is defined; its value is returned either way.
 */
export async function changeMcpFile<T>(
  path: string,
  change: (text: string | undefined) => McpFileChange<T> | undefined,
): Promise<{ written: boolean; value: T } | undefined> {
  const lock = `${path}.lock`;
  await takeLock(lock);
  try {
    const text = await readText(path);
    const changed = change(text);
    if (changed === undefined) {
      return undefined;
    }
    if (changed.text !== undefined) {
      await writeAtomic(path, changed.text);
    }
    return { written: changed.text !== undefined, value: changed.value };
  } finally {
    await rm(lock, { recursive: true, force: true });
  }
}
