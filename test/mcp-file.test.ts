import assert from "node:assert/strict";
import fs from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, it } from "node:test";

import {
  changeMcpFile,
  McpFileError,
  mcpPath,
  McpSymlinkError,
} from "../mcp-file.ts";

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(
    folders
      .splice(0)
      .map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

async function folder(): Promise<string> {
  const made = await mkdtemp(join(tmpdir(), "pi-sync-mcp-file-"));
  folders.push(made);
  return made;
}

it("uses the selected agent directory and leaves a missing file missing on a no-op", async () => {
  const root = await folder();
  const path = mcpPath({}, join(root, "agent"));
  assert.equal(path, join(root, "agent", "mcp.json"));
  await mkdir(join(root, "agent"));
  const result = await changeMcpFile(path, () => ({
    text: undefined,
    value: "unchanged",
  }));
  assert.deepEqual(result, { written: false, value: "unchanged" });
  await assert.rejects(stat(path), { code: "ENOENT" });
});

it("writes a new file atomically with mode 0600", async () => {
  const root = await folder();
  const path = join(root, "mcp.json");
  const result = await changeMcpFile(path, () => ({
    text: '{"mcpServers":{}}\n',
    value: "written",
  }));
  assert.deepEqual(result, { written: true, value: "written" });
  assert.equal(await readFile(path, "utf8"), '{"mcpServers":{}}\n');
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.includes(".tmp")),
    [],
  );
});

it("preserves an existing file mode and does not rewrite an unchanged value", async () => {
  const root = await folder();
  const path = join(root, "mcp.json");
  await writeFile(path, '{"mcpServers":{}}\n', { mode: 0o666 });
  await chmod(path, 0o666);
  const before = await stat(path);
  const result = await changeMcpFile(path, () => ({
    text: undefined,
    value: "unchanged",
  }));
  assert.equal(result?.written, false);
  assert.equal((await stat(path)).ino, before.ino);
  assert.equal((await stat(path)).mode & 0o777, 0o666);

  await changeMcpFile(path, () => ({
    text: '{"mcpServers":{"synthetic":{"command":"synthetic-command"}}}\n',
    value: "written",
  }));
  assert.equal((await stat(path)).mode & 0o777, 0o666);
});

it("re-reads after waiting for Pi's lock", async () => {
  const root = await folder();
  const path = join(root, "mcp.json");
  await writeFile(path, '{"mcpServers":{}}\n');
  await mkdir(`${path}.lock`);
  let seen = "";
  const pending = changeMcpFile(path, (text) => {
    seen = text ?? "";
    return { text: undefined, value: "read" };
  });
  await new Promise((resolve) => {
    setTimeout(resolve, 60);
  });
  await writeFile(path, '{"mcpServers":{"synthetic":{}}}\n');
  await rm(`${path}.lock`, { recursive: true, force: true });
  assert.deepEqual(await pending, { written: false, value: "read" });
  assert.equal(seen, '{"mcpServers":{"synthetic":{}}}\n');
});

it("reports file failures without retaining file text", async () => {
  const root = await folder();
  const path = join(root, "directory");
  await mkdir(path);
  await assert.rejects(
    changeMcpFile(path, () => ({ text: undefined, value: "unreachable" })),
    (error: unknown) =>
      error instanceof McpFileError &&
      error.operation === "read" &&
      error.message === "MCP file read failed" &&
      !error.message.includes("synthetic"),
  );
});

it("rejects a final-component symlink without reading or replacing it", async () => {
  const root = await folder();
  const target = join(root, "target.json");
  const path = join(root, "mcp.json");
  const targetText = JSON.stringify({
    mcpServers: {
      synthetic: {
        command: "synthetic-secret-command",
        url: "https://user:pass@synthetic.invalid/mcp",
      },
    },
  });
  await writeFile(target, targetText);
  await symlink(target, path);
  let called = false;
  await assert.rejects(
    changeMcpFile(path, () => {
      called = true;
      return { text: "replacement", value: "written" };
    }),
    (error: unknown) => {
      if (!(error instanceof McpSymlinkError)) {
        return false;
      }
      const rendered = `${error.name} ${error.message} ${error.stack}`;
      return (
        error.message === "MCP file is a symlink" &&
        !rendered.includes(target) &&
        !rendered.includes(targetText) &&
        !rendered.includes("synthetic-secret-command") &&
        !rendered.includes("user:pass")
      );
    },
  );
  assert.equal(called, false);
  assert.equal(await readlink(path), target);
  assert.equal(await readFile(target, "utf8"), targetText);
  assert.equal((await lstat(path)).isSymbolicLink(), true);
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.includes(".tmp")),
    [],
  );
});

it("rejects a symlink introduced before atomic replacement", async () => {
  const root = await folder();
  const target = join(root, "target.json");
  const path = join(root, "mcp.json");
  const originalText = '{"mcpServers":{}}\n';
  const targetText = JSON.stringify({
    mcpServers: {
      synthetic: {
        command: "synthetic-secret-command",
        url: "https://user:pass@synthetic.invalid/mcp",
      },
    },
  });
  await writeFile(path, originalText);
  await writeFile(target, targetText);
  const originalLstat = fs.promises.lstat;
  let calls = 0;
  const fakeLstat = async (...args: unknown[]) => {
    calls += 1;
    if (calls === 3) {
      await rm(path);
      await symlink(target, path);
    }
    return (originalLstat as (...values: unknown[]) => Promise<unknown>)(
      ...args,
    );
  };
  const restore = () => {
    fs.promises.lstat = originalLstat;
    syncBuiltinESMExports();
  };
  fs.promises.lstat = fakeLstat as typeof fs.promises.lstat;
  syncBuiltinESMExports();
  try {
    await assert.rejects(
      changeMcpFile(path, (text) => {
        assert.equal(text, originalText);
        return { text: "replacement", value: "written" };
      }),
      (error: unknown) => {
        if (!(error instanceof McpSymlinkError)) {
          return false;
        }
        const rendered = `${error.name} ${error.message} ${error.stack}`;
        return (
          error.message === "MCP file is a symlink" &&
          !rendered.includes(path) &&
          !rendered.includes(target) &&
          !rendered.includes(originalText) &&
          !rendered.includes(targetText) &&
          !rendered.includes("replacement") &&
          !rendered.includes("synthetic-secret-command") &&
          !rendered.includes("user:pass")
        );
      },
    );
  } finally {
    restore();
  }
  assert.equal(calls, 3);
  assert.equal(await readlink(path), target);
  assert.equal(await readFile(target, "utf8"), targetText);
  assert.equal((await lstat(path)).isSymbolicLink(), true);
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.includes(".tmp")),
    [],
  );
});
