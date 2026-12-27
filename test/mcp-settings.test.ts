import assert from "node:assert/strict";
import { it } from "node:test";

import type { McpTransport } from "@earendil-works/pi-roam/v1/mcp";
import { ids } from "@earendil-works/pi-roam/v1/testing";

import {
  McpFormatError,
  mergeMcpFile,
  transportHasCredentials,
} from "../mcp-settings.ts";

const stdio = (
  command: string,
  args: readonly string[] = [],
): McpTransport => ({
  kind: "stdio",
  command,
  args: [...args],
});
const http = (url: string): McpTransport => ({ kind: "http", url });
const file = (servers: Record<string, unknown>) =>
  JSON.stringify({ mcpServers: servers }, null, 2);

it("adopts exact transports and preserves Pi-only fields and servers", () => {
  const result = mergeMcpFile(
    file({
      same: {
        command: "synthetic-command",
        args: [],
        enabled: false,
        timeout: 600,
        auth: { mode: "synthetic" },
      },
      piOnly: { command: "pi-only-command", timeout: 600 },
    }),
    [
      {
        name: "same",
        transport: stdio("synthetic-command"),
        needsSignIn: false,
      },
      {
        name: "new",
        transport: http("https://synthetic.invalid/mcp"),
        needsSignIn: false,
      },
    ],
    [],
  );
  assert.deepEqual(result.ownedNames, ["new", "same"]);
  assert.deepEqual(result.notes, []);
  const parsed = JSON.parse(result.text!);
  assert.equal(parsed.mcpServers.same.enabled, true);
  assert.equal(parsed.mcpServers.same.timeout, 600);
  assert.deepEqual(parsed.mcpServers.same.auth, { mode: "synthetic" });
  assert.equal(parsed.mcpServers.piOnly.command, "pi-only-command");
  assert.equal(parsed.mcpServers.piOnly.timeout, 600);
  assert.equal(parsed.mcpServers.new.url, "https://synthetic.invalid/mcp");
  assert.equal(parsed.mcpServers.new.enabled, true);
});

it("leaves a first-run transport conflict untouched and reports only its name", () => {
  const before = file({ same: { command: "old-command", args: [] } });
  const result = mergeMcpFile(
    before,
    [{ name: "same", transport: stdio("new-command"), needsSignIn: false }],
    [],
  );
  assert.equal(result.text, undefined);
  assert.deepEqual(result.ownedNames, []);
  assert.deepEqual(result.notes, [
    { name: "same", reason: "transport-conflict" },
  ]);
});

it("updates an owned entry and removes only owned entries absent from Roam", () => {
  const updated = mergeMcpFile(
    file({
      same: { command: "old-command", args: [], timeout: 600 },
      gone: { command: "gone-command" },
      piOnly: { command: "pi-only-command", timeout: 600 },
    }),
    [{ name: "same", transport: stdio("new-command"), needsSignIn: false }],
    ["same", "gone"],
  );
  const parsed = JSON.parse(updated.text!);
  assert.equal(parsed.mcpServers.same.command, "new-command");
  assert.equal(parsed.mcpServers.same.timeout, 600);
  assert.equal(Object.hasOwn(parsed.mcpServers, "gone"), false);
  assert.equal(parsed.mcpServers.piOnly.command, "pi-only-command");
  assert.deepEqual(updated.ownedNames, ["same"]);
});

it("skips a new sign-in-dependent server but adopts an existing exact entry", () => {
  const skipped = mergeMcpFile(
    undefined,
    [
      {
        name: "needs-sign-in",
        transport: http("https://synthetic.invalid/mcp"),
        needsSignIn: true,
      },
    ],
    [],
  );
  assert.equal(skipped.text, undefined);
  assert.deepEqual(skipped.ownedNames, []);
  assert.deepEqual(skipped.notes, [
    { name: "needs-sign-in", reason: "sign-in-required" },
  ]);

  const adopted = mergeMcpFile(
    file({
      "needs-sign-in": {
        url: "https://synthetic.invalid/mcp",
        timeout: 600,
        auth: { mode: "synthetic" },
      },
    }),
    [
      {
        name: "needs-sign-in",
        transport: http("https://synthetic.invalid/mcp"),
        needsSignIn: true,
      },
    ],
    [],
  );
  assert.deepEqual(adopted.ownedNames, ["needs-sign-in"]);
  const parsed = JSON.parse(adopted.text!);
  assert.equal(parsed.mcpServers["needs-sign-in"].timeout, 600);
  assert.deepEqual(parsed.mcpServers["needs-sign-in"].auth, {
    mode: "synthetic",
  });
});

it("treats credentials in an address as sign-in-dependent without retaining the address in errors", () => {
  assert.equal(
    transportHasCredentials(http("https://user:pass@synthetic.invalid/mcp")),
    true,
  );
  assert.equal(
    transportHasCredentials(http("https://synthetic.invalid/mcp")),
    false,
  );
  assert.equal(
    transportHasCredentials(http("https://synthetic.invalid/mcp?view=full")),
    false,
  );
  assert.equal(
    transportHasCredentials(
      http("https://synthetic.invalid/mcp?access_token=synthetic"),
    ),
    true,
  );
  assert.equal(
    transportHasCredentials(http("https://synthetic.invalid/mcp#synthetic")),
    true,
  );
  const result = mergeMcpFile(
    undefined,
    [
      {
        name: "credentialed",
        transport: http("https://user:pass@synthetic.invalid/mcp"),
        needsSignIn: false,
      },
    ],
    [],
  );
  assert.equal(result.text, undefined);
  assert.deepEqual(result.notes, [
    { name: "credentialed", reason: "sign-in-required" },
  ]);
  assert.equal(JSON.stringify(result).includes("user:pass"), false);
});

const queryRejections = [
  {
    name: "a benign query",
    url: "https://synthetic.invalid/mcp?view=full",
    key: "view",
    value: "full",
    needsSignIn: false,
  },
  {
    name: "a signed query",
    url: "https://synthetic.invalid/mcp?X-Amz-Signature=synthetic-signature",
    key: "X-Amz-Signature",
    value: "synthetic-signature",
    needsSignIn: true,
  },
] as const;

for (const { key, name, needsSignIn, url, value } of queryRejections) {
  it(`rejects a new HTTP entry with ${name} without retaining it`, () => {
    const result = mergeMcpFile(
      undefined,
      [{ name: "query-server", transport: http(url), needsSignIn }],
      [],
    );
    assert.equal(result.text, undefined);
    assert.deepEqual(result.ownedNames, []);
    assert.deepEqual(result.notes, [
      { name: "query-server", reason: "query-not-allowed" },
    ]);
    const rendered = JSON.stringify(result);
    assert.equal(rendered.includes(url), false);
    assert.equal(rendered.includes(key), false);
    assert.equal(rendered.includes(value), false);
  });
}

it("adopts an exact existing query-bearing HTTP entry and preserves Pi-only fields", () => {
  const url =
    "https://synthetic.invalid/mcp?X-Amz-Signature=synthetic-signature";
  const result = mergeMcpFile(
    file({
      same: {
        url,
        enabled: false,
        timeout: 600,
        auth: { mode: "synthetic" },
      },
    }),
    [{ name: "same", transport: http(url), needsSignIn: true }],
    [],
  );
  assert.deepEqual(result.ownedNames, ["same"]);
  assert.deepEqual(result.notes, []);
  const parsed = JSON.parse(result.text!);
  assert.equal(parsed.mcpServers.same.url, url);
  assert.equal(parsed.mcpServers.same.enabled, true);
  assert.equal(parsed.mcpServers.same.timeout, 600);
  assert.deepEqual(parsed.mcpServers.same.auth, { mode: "synthetic" });
});

it("keeps an owned entry when its changed transport carries credentials", () => {
  const before = file({
    same: { url: "https://synthetic.invalid/old", timeout: 600 },
  });
  const result = mergeMcpFile(
    before,
    [
      {
        name: "same",
        transport: http("https://user:pass@synthetic.invalid/new"),
        needsSignIn: false,
      },
    ],
    ["same"],
  );
  assert.equal(result.text, undefined);
  assert.deepEqual(result.ownedNames, ["same"]);
  assert.deepEqual(result.notes, [
    { name: "same", reason: "transport-conflict" },
  ]);
  assert.equal(JSON.stringify(result).includes("user:pass"), false);
});

it("returns no text for an unchanged file and rejects malformed JSON value-free", () => {
  const unchanged = mergeMcpFile(
    file({ same: { command: "synthetic-command", args: [], enabled: true } }),
    [
      {
        name: "same",
        transport: stdio("synthetic-command"),
        needsSignIn: false,
      },
    ],
    ["same"],
  );
  assert.equal(unchanged.text, undefined);
  assert.deepEqual(unchanged.ownedNames, ["same"]);
  assert.throws(
    () => mergeMcpFile("{not-json", [], []),
    (error: unknown) =>
      error instanceof McpFormatError &&
      error.message === "MCP settings are malformed" &&
      !error.message.includes("not-json"),
  );
});

it("checks the optional transport type and repairs it only for owned entries", () => {
  const conflict = mergeMcpFile(
    file({
      same: { url: "https://synthetic.invalid/mcp", type: "stdio" },
    }),
    [
      {
        name: "same",
        transport: http("https://synthetic.invalid/mcp"),
        needsSignIn: false,
      },
    ],
    [],
  );
  assert.equal(conflict.text, undefined);
  assert.deepEqual(conflict.notes, [
    { name: "same", reason: "transport-conflict" },
  ]);

  const updated = mergeMcpFile(
    file({ same: { command: "old-command", type: "http", timeout: 600 } }),
    [{ name: "same", transport: stdio("new-command"), needsSignIn: false }],
    ["same"],
  );
  const parsed = JSON.parse(updated.text!);
  assert.equal(Object.hasOwn(parsed.mcpServers.same, "type"), false);
  assert.equal(parsed.mcpServers.same.timeout, 600);

  const compatible = mergeMcpFile(
    file({
      same: {
        url: "https://synthetic.invalid/mcp",
        type: "streamable-http",
        timeout: 600,
      },
    }),
    [
      {
        name: "same",
        transport: http("https://synthetic.invalid/mcp"),
        needsSignIn: false,
      },
    ],
    [],
  );
  assert.equal(
    JSON.parse(compatible.text!).mcpServers.same.type,
    "streamable-http",
  );
});

it("does not treat an unconfirmed empty snapshot as a removal", () => {
  const before = file({ gone: { command: "gone-command" } });
  const blocked = mergeMcpFile(before, [], ["gone"]);
  assert.equal(blocked.text, undefined);
  assert.deepEqual(blocked.ownedNames, ["gone"]);

  const confirmed = mergeMcpFile(before, [], ["gone"], true);
  const parsed = JSON.parse(confirmed.text!);
  assert.equal(Object.hasOwn(parsed.mcpServers, "gone"), false);
  assert.deepEqual(confirmed.ownedNames, []);
});

it("handles server names that are prototype keys", () => {
  const name = "__proto__";
  const before = JSON.stringify({
    mcpServers: { [name]: { command: "old-command", args: [] } },
  });
  const result = mergeMcpFile(
    before,
    [{ name, transport: stdio("new-command"), needsSignIn: false }],
    [name],
  );
  const parsed = JSON.parse(result.text!);
  assert.equal(Object.hasOwn(parsed.mcpServers, name), true);
  assert.equal(parsed.mcpServers[name].command, "new-command");
});

const transportConflicts = [
  {
    name: "an HTTP URL",
    entry: {
      command: "synthetic-command",
      args: [],
      url: "https://synthetic.invalid/mcp",
    },
    transport: stdio("synthetic-command"),
  },
  {
    name: "different stdio arguments",
    entry: { command: "synthetic-command", args: ["--old"] },
    transport: stdio("synthetic-command", ["--new"]),
  },
  {
    name: "a different stdio folder",
    entry: { command: "synthetic-command", args: [], cwd: "/srv/old" },
    transport: {
      ...stdio("synthetic-command"),
      folder: ids.folder("/srv/new"),
    },
  },
] as const;

for (const { entry, name, transport } of transportConflicts) {
  it(`leaves a first-run entry with ${name} untouched`, () => {
    const result = mergeMcpFile(
      file({ same: entry }),
      [{ name: "same", transport, needsSignIn: false }],
      [],
    );
    assert.equal(result.text, undefined);
    assert.deepEqual(result.ownedNames, []);
    assert.deepEqual(result.notes, [
      { name: "same", reason: "transport-conflict" },
    ]);
  });
}
