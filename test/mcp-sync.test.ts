// End-to-end MCP sync on an isolated things host. Every server and file value below is synthetic.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import {
  BACKGROUND_CONTEXT as context,
  defineFacet,
  type IdOf,
  type Source,
  type ThingId,
  ThingsList,
  withTicks,
} from "@earendil-works/pi-roam/v1";
import {
  McpServerKind,
  type McpTransport,
  type McpTransportInput,
} from "@earendil-works/pi-roam/v1/mcp";
import {
  ConfigFiles,
  ServerRuntime,
  ThingKinds,
  thingServer,
} from "@earendil-works/pi-roam/v1/server";
import {
  ids,
  type KindServer,
  kindServer,
} from "@earendil-works/pi-roam/v1/testing";

import { followed } from "../changes.ts";
import { PiSyncSettingsKind, PiSyncSettingsValue } from "../contract.ts";
import { McpOwnershipStore } from "../mcp-ownership.ts";
import { serveMcpSync } from "../mcp-server.ts";
import { type McpReading, readMcpSnapshot } from "../mcp-source.ts";
import { piSyncPlugin } from "../plugin.ts";
import {
  cleanReport,
  fixtureMcpFacet,
  FixtureMcpStore,
  type FixtureReport,
  fixtureRuntime,
  type FixtureValue,
} from "./mcp-fixture.ts";

/* eslint-disable no-await-in-loop -- test helpers poll until the event-driven sync settles. */
const ROOT = fileURLToPath(new URL("../", import.meta.url));
const BY: Source = { kind: "plugin", plugin: ids.plugin("test.maker") };
const TestSettingsValue = piSyncPlugin.thingValue(PiSyncSettingsKind, "value", {
  version: 1,
  schema: PiSyncSettingsValue,
  empty: { agentDir: "" },
});
let ownershipFailures = 0;
let ownershipFailureEnabled = false;
let ownershipReplaceCalls = 0;
const mcpOnly = defineFacet((host) => {
  const serve = host.serve.bind(host) as (...values: unknown[]) => unknown;
  const syncHost = new Proxy(host, {
    get(target, property) {
      if (property !== "serve") {
        return Reflect.get(target, property, target) as unknown;
      }
      return (
        type: unknown,
        factory: (...args: unknown[]) => unknown,
        ...rest: unknown[]
      ) => {
        if (type !== McpOwnershipStore) {
          return serve(type, factory, ...rest);
        }
        return serve(
          type,
          (...args: unknown[]) => {
            const implementation = factory(...args) as {
              replace: (args: unknown, ctx: unknown) => Promise<unknown>;
            };
            return {
              ...implementation,
              replace: async (args: unknown, ctx: unknown) => {
                ownershipReplaceCalls += 1;
                if (ownershipFailureEnabled || ownershipFailures > 0) {
                  if (ownershipFailures > 0) {
                    ownershipFailures -= 1;
                  }
                  throw new Error("synthetic ownership detail");
                }
                return implementation.replace(args, ctx);
              },
            };
          },
          ...rest,
        );
      };
    },
  });
  serveMcpSync(syncHost);
  thingServer(host, PiSyncSettingsKind, {
    values: [TestSettingsValue],
    implement: ({ self, thing }) => {
      const value = TestSettingsValue.at(self, thing);
      const stored = value.value;
      return {
        agentDir: () => self.derive([stored], ([now]) => now.agentDir),
        configure: async (change, ctx) => {
          let written = { agentDir: "" };
          await value.update((now) => {
            written = { agentDir: change.agentDir?.trim() ?? now.agentDir };
            return written;
          }, ctx);
          return written;
        },
      };
    },
    making: async ({ input, thing }, ctx) => {
      await TestSettingsValue.start(
        thing,
        { agentDir: input.agentDir?.trim() ?? "" },
        ctx,
      );
    },
  });
});

let world: KindServer<typeof PiSyncSettingsKind>;
let runtime: ReturnType<typeof fixtureRuntime>;
let root: string;
let destination: string;
let previousAgentDir: string | undefined;
let previousConsoleError: typeof console.error;
let reports: string[] = [];
const path = () => join(destination, "mcp.json");

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "pi-sync-mcp-"));
  destination = join(root, "agent");
  await mkdir(destination);
  previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = destination;
  reports = [];
  ownershipFailures = 0;
  ownershipFailureEnabled = false;
  ownershipReplaceCalls = 0;
  previousConsoleError = console.error;
  console.error = (...args: unknown[]) => {
    reports.push(args.map(String).join(" "));
  };
  runtime = fixtureRuntime();
  world = await kindServer(
    { name: "andornaut.pi-sync", root: ROOT, server: mcpOnly },
    PiSyncSettingsKind,
    context,
    [runtime.facet, fixtureMcpFacet],
  );
});

afterEach(async () => {
  try {
    await world?.close();
  } finally {
    console.error = previousConsoleError;
  }
  if (previousAgentDir === undefined) {
    delete process.env.PI_CODING_AGENT_DIR;
  } else {
    process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  }
  await rm(root, { recursive: true, force: true });
});

async function make(
  name: string,
  transport: McpTransportInput,
  source?: string,
): Promise<IdOf<typeof McpServerKind>> {
  return world.things.make(
    {
      kind: McpServerKind.name,
      name,
      workspace: world.pi,
      input: { transport, ...(source === undefined ? {} : { source }) },
      by: BY,
    },
    context,
  ) as Promise<IdOf<typeof McpServerKind>>;
}

async function patch(
  thing: ThingId,
  change: Partial<FixtureValue>,
): Promise<void> {
  await world.host.root(async (ctx) => {
    const store = await ctx.get(FixtureMcpStore, {});
    const current = await store.values.get(thing, ctx);
    assert.notEqual(current, undefined);
    await store.set({ thing, value: { ...current!, ...change } }, ctx);
  }, context);
}

async function remove(thing: ThingId): Promise<void> {
  await world.things.remove({ thing, workspace: world.pi }, context);
}

type McpFile = {
  mcpServers: Record<string, Record<string, unknown>>;
};

async function read(file = path()): Promise<McpFile> {
  return JSON.parse(await readFile(file, "utf8")) as McpFile;
}

async function settled(
  done: (now: McpFile | undefined) => boolean,
  file = path(),
): Promise<McpFile | undefined> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const now = await read(file).catch(() => undefined);
    if (done(now) || Date.now() > deadline) {
      return now;
    }
    await delay(50);
  }
}

async function ownedNames(agentDir = destination): Promise<readonly string[]> {
  return world.host.root(async (ctx) => {
    const ownership = await ctx.get(McpOwnershipStore, {});
    return ownership.names({ agentDir }, ctx);
  }, context);
}

async function settledOwnedNames(
  agentDir: string,
  expected: readonly string[],
): Promise<readonly string[]> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const actual = await ownedNames(agentDir);
    if (
      JSON.stringify(actual) === JSON.stringify(expected) ||
      Date.now() > deadline
    ) {
      return actual;
    }
    await delay(50);
  }
}

const stdio = (command: string): McpTransport => ({
  kind: "stdio",
  command,
  args: [],
});

async function configureAgentDir(agentDir: string): Promise<void> {
  await world.host.root(async (ctx) => {
    const list = await ctx.get(ThingsList, {
      workspace: world.pi,
      kind: PiSyncSettingsKind.name,
      from: "here",
    });
    const watching = await list.list.watch(ctx);
    const row = watching.value.rows[0];
    await watching.stop();
    assert.notEqual(row, undefined);
    const read = withTicks(
      await ctx.get(PiSyncSettingsKind.contract, {
        workspace: world.pi,
        thing: row!.thing,
      }),
      "edit",
    );
    assert.notEqual(read, undefined);
    await read!.configure({ agentDir }, ctx);
  }, context);
}

function cleanReportForTest(
  mode: "clean" | "pending" | "refused" | "unreadable" | "unchecked",
): FixtureReport {
  const report = cleanReport();
  if (mode === "pending") {
    return { ...report, pending: ["synthetic"] };
  }
  if (mode === "refused") {
    return {
      ...report,
      entries: [
        {
          reporter: "pi.mcp:fixture",
          at: "/mcpServers/synthetic",
          status: "not-applied",
          text: "synthetic",
        },
      ],
    };
  }
  if (mode === "unreadable") {
    return {
      ...report,
      layers: [
        {
          layer: "pi",
          state: "unreadable",
          looked: [],
          sources: [],
          leaves: [],
        },
      ],
    };
  }
  return report;
}

it("adopts, updates and removes owned servers while preserving Pi-only data", async () => {
  await writeFile(
    path(),
    JSON.stringify({
      mcpServers: {
        same: {
          command: "synthetic-command",
          args: [],
          enabled: false,
          timeout: 600,
          auth: { mode: "synthetic" },
        },
        piOnly: { command: "pi-only-command", timeout: 600 },
      },
    }),
    { mode: 0o600 },
  );
  const same = await make("same", stdio("synthetic-command"));
  const adopted = await settled(
    (now) => now?.mcpServers?.same?.enabled === true,
  );
  assert.equal(adopted?.mcpServers.same.timeout, 600);
  assert.deepEqual(adopted?.mcpServers.same.auth, { mode: "synthetic" });
  assert.equal(adopted?.mcpServers.piOnly.timeout, 600);
  assert.deepEqual(reports, []);
  assert.deepEqual(await settledOwnedNames(destination, ["same"]), ["same"]);
  assert.equal((await stat(path())).mode & 0o777, 0o600);

  await patch(same, { transport: stdio("new-command") });
  const updated = await settled(
    (now) => now?.mcpServers?.same?.command === "new-command",
  );
  assert.equal(updated?.mcpServers.same.timeout, 600);
  assert.equal(updated?.mcpServers.piOnly.command, "pi-only-command");

  const temporary = await make("temporary", {
    kind: "http",
    url: "https://synthetic.invalid/mcp",
  });
  await settled((now) => now?.mcpServers?.temporary !== undefined);
  await remove(temporary);
  const removed = await settled(
    (now) => now?.mcpServers?.temporary === undefined,
  );
  assert.equal(removed?.mcpServers.piOnly.command, "pi-only-command");

  await remove(same);
  const final = await settled((now) => now?.mcpServers?.same === undefined);
  assert.equal(final?.mcpServers.piOnly.command, "pi-only-command");
  assert.deepEqual(await settledOwnedNames(destination, []), []);
});

async function reported(name: string): Promise<string> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const text = reports.join("\n");
    if (text.includes(name) || Date.now() > deadline) {
      return text;
    }
    await delay(50);
  }
}

async function reportedFailure(): Promise<string> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const text = reports.join("\n");
    if (reports.length > 0 || Date.now() > deadline) {
      return text;
    }
    await delay(50);
  }
}

async function reportedWithoutWrite(name: string): Promise<string> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const text = reports.join("\n");
    if (text.includes(name)) {
      return text;
    }
    const written = await stat(path()).then(
      () => true,
      () => false,
    );
    assert.equal(
      written,
      false,
      "new query-bearing HTTP entry was written before its report",
    );
    if (Date.now() > deadline) {
      return text;
    }
    await delay(50);
  }
}

async function readCurrentSnapshot() {
  const runtimeValue = await world.host.registry(ServerRuntime, context);
  const configFiles = await world.host.registry(ConfigFiles, context);
  const kinds = await world.host.registry(ThingKinds, context);
  const { changedSinceStart, close, follow, notify } = followed();
  const detachments: (() => void)[] = [];
  try {
    return await world.host.root(
      (ctx) =>
        readMcpSnapshot({
          runtime: runtimeValue,
          configFiles,
          kinds,
          follow,
          notify,
          onAttach: (detach) => {
            detachments.push(detach);
          },
          changedSinceStart,
          ctx,
        }),
      context,
    );
  } finally {
    for (const detach of detachments) {
      detach();
    }
    close();
  }
}

it("leaves a first-run conflict and a removed Roam server alone", async () => {
  const before = `${JSON.stringify(
    {
      mcpServers: {
        same: { command: "old-command", args: [], timeout: 600 },
        piOnly: { command: "pi-only-command" },
      },
    },
    null,
    2,
  )}\n`;
  await writeFile(path(), before);
  const thing = await make("same", stdio("new-command"));
  const report = await reported("same");
  assert.equal(report.includes("new-command"), false);
  assert.equal(report.includes("old-command"), false);
  assert.equal(await readFile(path(), "utf8"), before);
  assert.deepEqual(await ownedNames(), []);

  await remove(thing);
  await delay(400);
  assert.equal(await readFile(path(), "utf8"), before);
});

it("skips new sign-in-dependent servers with a value-free report and adopts an existing Pi entry", async () => {
  await make(
    "needs-sign-in",
    { kind: "http", url: "https://synthetic.invalid/mcp" },
    "synthetic-source",
  );
  const report = await reported("needs-sign-in");
  assert.equal(report.includes("synthetic-source"), false);
  assert.equal(report.includes("synthetic.invalid"), false);
  await assert.rejects(stat(path()), { code: "ENOENT" });

  await writeFile(
    path(),
    JSON.stringify({
      mcpServers: {
        existing: {
          url: "https://synthetic.invalid/mcp",
          timeout: 600,
          auth: { mode: "synthetic" },
        },
      },
    }),
  );
  await make(
    "existing",
    { kind: "http", url: "https://synthetic.invalid/mcp" },
    "synthetic-source",
  );
  const adopted = await settled(
    (now) => now?.mcpServers?.existing?.enabled === true,
  );
  assert.equal(adopted?.mcpServers.existing.timeout, 600);
  assert.deepEqual(adopted?.mcpServers.existing.auth, { mode: "synthetic" });
  assert.deepEqual(await settledOwnedNames(destination, ["existing"]), [
    "existing",
  ]);
});

it("rejects a new query-bearing HTTP server with a value-free report", async () => {
  const url =
    "https://synthetic.invalid/mcp?X-Amz-Signature=synthetic-signature";
  await make("query-server", { kind: "http", url });
  const report = await reportedWithoutWrite("query-server");
  assert.match(report, /query parameters are not allowed/);
  assert.equal(report.includes(url), false);
  assert.equal(report.includes("X-Amz-Signature"), false);
  assert.equal(report.includes("synthetic-signature"), false);
  assert.equal(report.includes("synthetic.invalid"), false);
  await assert.rejects(stat(path()), { code: "ENOENT" });
  assert.deepEqual(await ownedNames(), []);
});

for (const mode of [
  "pending",
  "refused",
  "unreadable",
  "unchecked",
  "stale",
] as const) {
  it(`writes nothing for a ${mode} config snapshot, then follows recovery`, async () => {
    if (mode === "stale") {
      runtime.setCurrent(false);
    } else {
      const report = cleanReportForTest(mode);
      runtime.setCheck({
        files: [report],
        checked: mode !== "unchecked",
      });
    }
    await make("synthetic", stdio("synthetic-command"));
    await delay(400);
    await assert.rejects(stat(path()), { code: "ENOENT" });
    assert.equal(reports.length, 0);

    if (mode === "stale") {
      runtime.setCurrent(true);
    } else {
      runtime.setCheck({ files: [cleanReportForTest("clean")], checked: true });
    }
    const written = await settled(
      (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
    );
    assert.equal(written?.mcpServers.synthetic.enabled, true);
  });
}

it("returns no snapshot when an aborted read fails", async () => {
  const controller = new AbortController();
  const reading = await readMcpSnapshot({
    ctx: { abortSignal: controller.signal },
    follow: async () => {
      controller.abort();
      throw new Error("synthetic abort detail");
    },
  } as unknown as McpReading);
  assert.equal(reading, undefined);
});

it("reports an unexpected config read failure value-free and recovers", async () => {
  runtime.setCheck(new Error("synthetic read detail"));
  await make("synthetic", stdio("synthetic-command"));
  const report = await reportedFailure();
  assert.match(report, /MCP settings could not be read/);
  assert.equal(report.includes("synthetic read detail"), false);
  assert.equal(report.includes("synthetic-command"), false);
  await assert.rejects(stat(path()), { code: "ENOENT" });

  runtime.setCheck({ files: [cleanReportForTest("clean")], checked: true });
  const written = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  assert.equal(written?.mcpServers.synthetic.enabled, true);
});

it("reports ownership failure after a write and recovers", async () => {
  ownershipFailures = 1;
  const thing = await make("synthetic", stdio("synthetic-command"));
  const report = await reported(
    "MCP file changed but ownership is unconfirmed",
  );
  assert.match(report, /MCP file changed but ownership is unconfirmed/);
  assert.equal(report.includes("MCP settings could not be read"), false);
  assert.equal(report.includes("synthetic ownership detail"), false);
  assert.equal(report.includes("synthetic-command"), false);
  const written = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  assert.equal(written?.mcpServers.synthetic.command, "synthetic-command");

  runtime.fire();
  assert.deepEqual(await settledOwnedNames(destination, ["synthetic"]), [
    "synthetic",
  ]);
  await patch(thing, { transport: stdio("new-command") });
  const recovered = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "new-command",
  );
  assert.equal(recovered?.mcpServers.synthetic.command, "new-command");
  assert.deepEqual(await settledOwnedNames(destination, ["synthetic"]), [
    "synthetic",
  ]);
  assert.equal(
    reports.join("\n").includes("synthetic ownership detail"),
    false,
  );
  assert.equal(
    reports.join("\n").includes("MCP settings could not be read"),
    false,
  );
});

it("reports a symlink destination value-free and recovers after replacement", async () => {
  const target = join(root, "target.json");
  const targetText = JSON.stringify({
    mcpServers: {
      synthetic: {
        command: "synthetic-secret-command",
        url: "https://user:pass@synthetic.invalid/mcp",
      },
    },
  });
  await writeFile(target, targetText);
  await symlink(target, path());
  await make("synthetic", stdio("synthetic-command"));
  const report = await reported("mcp.json is a symlink");
  assert.match(report, /mcp\.json is a symlink/);
  assert.equal(report.includes(target), false);
  assert.equal(report.includes(targetText), false);
  assert.equal(report.includes("synthetic-secret-command"), false);
  assert.equal(report.includes("user:pass"), false);
  assert.equal(await readFile(target, "utf8"), targetText);
  assert.equal(await readFile(path(), "utf8"), targetText);

  await rm(path());
  await writeFile(path(), JSON.stringify({ mcpServers: {} }));
  runtime.fire();
  const written = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  assert.equal(written?.mcpServers.synthetic.enabled, true);
});

it("keeps a malformed destination unchanged and recovers when Pi fixes it", async () => {
  await writeFile(path(), "{not-json");
  await make("synthetic", stdio("synthetic-command"));
  const report = await reportedFailure();
  assert.equal(report.includes("not-json"), false);
  assert.equal(report.includes("synthetic-command"), false);
  assert.equal(await readFile(path(), "utf8"), "{not-json");

  await writeFile(
    path(),
    JSON.stringify({ mcpServers: { piOnly: { command: "pi-only-command" } } }),
  );
  const recovered = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  assert.equal(recovered?.mcpServers.piOnly.command, "pi-only-command");
});

it("does not delete or overwrite while a source transport is incomplete", async () => {
  const thing = await make("synthetic", stdio("synthetic-command"));
  await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  await patch(thing, { transport: null });
  await delay(350);
  await writeFile(
    path(),
    JSON.stringify({
      mcpServers: {
        synthetic: {
          command: "pi-edit",
          args: [],
          enabled: true,
          timeout: 600,
        },
      },
    }),
  );
  await delay(350);
  assert.equal((await read()).mcpServers.synthetic.command, "pi-edit");

  await patch(thing, { transport: stdio("synthetic-command") });
  const restored = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  assert.equal(restored?.mcpServers.synthetic.timeout, 600);
});

it("follows an external Pi edit and restores only the Roam-owned transport", async () => {
  await make("synthetic", stdio("synthetic-command"));
  await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  await writeFile(
    path(),
    JSON.stringify({
      mcpServers: {
        synthetic: {
          command: "pi-edit",
          args: [],
          enabled: true,
          timeout: 600,
          auth: { mode: "synthetic" },
        },
      },
    }),
  );
  const restored = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  assert.equal(restored?.mcpServers.synthetic.timeout, 600);
  assert.deepEqual(restored?.mcpServers.synthetic.auth, { mode: "synthetic" });
});

it("keeps ownership across a facet reload", async () => {
  const thing = await make("synthetic", stdio("synthetic-command"));
  await make("remaining", stdio("remaining-command"));
  await settled(
    (now) =>
      now?.mcpServers?.synthetic?.command === "synthetic-command" &&
      now?.mcpServers?.remaining?.command === "remaining-command",
  );
  assert.deepEqual(
    await settledOwnedNames(destination, ["remaining", "synthetic"]),
    ["remaining", "synthetic"],
  );

  await world.reload();
  await remove(thing);
  const removed = await settled(
    (now) => now?.mcpServers?.synthetic === undefined,
  );
  assert.equal(removed?.mcpServers.remaining.command, "remaining-command");
  assert.deepEqual(await settledOwnedNames(destination, ["remaining"]), [
    "remaining",
  ]);
});

it("does not erase owned entries from an unconfirmed empty source", async () => {
  await writeFile(
    path(),
    JSON.stringify({
      mcpServers: { ghost: { command: "ghost-command", args: [] } },
    }),
  );
  await world.host.root(async (ctx) => {
    const ownership = await ctx.get(McpOwnershipStore, {});
    await ownership.replace({ agentDir: destination, names: ["ghost"] }, ctx);
  }, context);
  await delay(400);
  assert.equal((await read()).mcpServers.ghost.command, "ghost-command");
  assert.deepEqual(await ownedNames(), ["ghost"]);
});

it("recovers through a retained attachment after an attach failure", async () => {
  const thing = await make("synthetic", stdio("synthetic-command"));
  await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  runtime.setAttach(false);
  await patch(thing, { transport: stdio("new-command") });
  await delay(400);
  assert.equal(
    (await read()).mcpServers.synthetic.command,
    "synthetic-command",
  );

  runtime.setAttach(true);
  const recovered = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "new-command",
  );
  assert.equal(recovered?.mcpServers.synthetic.command, "new-command");
});

it("reports an invalid destination name and refuses the whole snapshot", async () => {
  const thing = await make("friendly name", stdio("synthetic-command"));
  await make("valid", stdio("valid-command"));
  const report = await reported("friendly name");
  assert.match(report, /invalid destination name/);
  assert.equal(report.includes("synthetic-command"), false);
  assert.equal(report.includes("valid-command"), false);
  await delay(400);
  await assert.rejects(stat(path()), { code: "ENOENT" });

  await patch(thing, { alias: "friendly-name" });
  const written = await settled(
    (now) =>
      now?.mcpServers?.["friendly-name"]?.command === "synthetic-command" &&
      now?.mcpServers?.valid?.command === "valid-command",
  );
  assert.equal(written?.mcpServers["friendly-name"].enabled, true);
  assert.equal(written?.mcpServers.valid.enabled, true);
});

it("reports a namespace collision value-free and recovers after an alias change", async () => {
  await make("a-b", stdio("first-command"));
  const second = await make("a_b", stdio("second-command"));
  await assert.rejects(readCurrentSnapshot(), (error: unknown) => {
    assert.equal((error as Error).name, "McpNamespaceConflictError");
    assert.equal(
      (error as Error).message,
      "duplicate MCP destination namespace",
    );
    assert.deepEqual(
      (error as { readonly aliases: readonly string[] }).aliases,
      ["a-b", "a_b"],
    );
    return true;
  });
  const report = await reported("destination namespace");
  assert.match(
    report,
    /MCP servers a-b and a_b share a destination namespace; nothing was written/,
  );
  assert.equal(report.includes("first-command"), false);
  assert.equal(report.includes("second-command"), false);
  await assert.rejects(stat(path()), { code: "ENOENT" });
  assert.deepEqual(await ownedNames(), []);

  await patch(second, { alias: "a_b_2" });
  const written = await settled(
    (now) =>
      now?.mcpServers?.["a-b"]?.command === "first-command" &&
      now?.mcpServers?.a_b_2?.command === "second-command",
  );
  assert.equal(written?.mcpServers["a-b"].enabled, true);
  assert.equal(written?.mcpServers.a_b_2.enabled, true);
  assert.deepEqual(await settledOwnedNames(destination, ["a-b", "a_b_2"]), [
    "a-b",
    "a_b_2",
  ]);
});

it("does not apply ownership from another agent directory", async () => {
  await make("shared", stdio("roam-command"));
  await settled((now) => now?.mcpServers?.shared?.command === "roam-command");
  const other = join(root, "other-agent");
  await mkdir(other);
  const otherPath = join(other, "mcp.json");
  await writeFile(
    otherPath,
    JSON.stringify({
      mcpServers: {
        shared: { command: "pi-only-command", args: [], timeout: 600 },
        piOnly: { command: "pi-only-command" },
      },
    }),
  );
  await configureAgentDir(other);
  await delay(400);
  const conflict = await read(otherPath);
  assert.equal(conflict.mcpServers.shared.command, "pi-only-command");
  assert.equal(conflict.mcpServers.shared.timeout, 600);
  assert.deepEqual(await ownedNames(other), []);
  assert.equal((await read()).mcpServers.shared.command, "roam-command");

  await writeFile(
    otherPath,
    JSON.stringify({
      mcpServers: {
        shared: {
          command: "roam-command",
          args: [],
          enabled: false,
          timeout: 600,
        },
      },
    }),
  );
  const adopted = await settled(
    (now) => now?.mcpServers?.shared?.enabled === true,
    otherPath,
  );
  assert.equal(adopted?.mcpServers.shared.timeout, 600);
  assert.deepEqual(await settledOwnedNames(other, ["shared"]), ["shared"]);
  assert.deepEqual(await settledOwnedNames(destination, ["shared"]), [
    "shared",
  ]);
});

it("follows a configured agent-directory change and watches the new file", async () => {
  const thing = await make("synthetic", stdio("synthetic-command"));
  await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  const other = join(root, "other-agent");
  await mkdir(other);
  const otherPath = join(other, "mcp.json");
  await configureAgentDir(other);
  const switched = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
    otherPath,
  );
  assert.equal(switched?.mcpServers.synthetic.enabled, true);
  assert.equal(
    (await read()).mcpServers.synthetic.command,
    "synthetic-command",
  );

  await patch(thing, { transport: stdio("new-command") });
  const updated = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "new-command",
    otherPath,
  );
  assert.equal(updated?.mcpServers.synthetic.command, "new-command");
  assert.equal(
    (await read()).mcpServers.synthetic.command,
    "synthetic-command",
  );
});

it("reports watcher setup failure and reattaches on the next event", async () => {
  await rm(destination, { recursive: true, force: true });
  await make("synthetic", stdio("synthetic-command"));
  const report = await reported("MCP destination watcher failed");
  assert.match(report, /MCP destination watcher failed/);
  assert.equal(report.includes("synthetic-command"), false);
  await assert.rejects(stat(path()), { code: "ENOENT" });

  await mkdir(destination);
  runtime.fire();
  const written = await settled(
    (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
  );
  assert.equal(written?.mcpServers.synthetic.enabled, true);
});

it("reports a runtime watcher failure and reattaches", async () => {
  const originalWatch = fs.watch;
  let failWatcher = true;
  let emitFailure: (() => void) | undefined;
  let reattached = false;
  const fakeWatch = (...args: unknown[]) => {
    if (args[0] === destination) {
      if (failWatcher) {
        const watcher = new EventEmitter() as EventEmitter & {
          close: () => void;
        };
        watcher.close = () => {
          queueMicrotask(() => watcher.emit("close"));
        };
        emitFailure = () =>
          watcher.emit("error", new Error("synthetic watcher detail"));
        return watcher;
      }
      if (emitFailure !== undefined) {
        reattached = true;
      }
    }
    return (originalWatch as (...values: unknown[]) => unknown)(...args);
  };
  fs.watch = fakeWatch as typeof fs.watch;
  syncBuiltinESMExports();
  try {
    await make("synthetic", stdio("synthetic-command"));
    await settled(
      (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
    );
    const fail = emitFailure;
    assert.notEqual(fail, undefined);
    failWatcher = false;
    fail!();
    const report = await reported("MCP destination watcher failed");
    assert.match(report, /MCP destination watcher failed/);
    assert.equal(report.includes("synthetic watcher detail"), false);

    runtime.fire();
    const observedReattachment = async (deadline: number): Promise<boolean> => {
      if (reattached || Date.now() > deadline) {
        return reattached;
      }
      await delay(50);
      return observedReattachment(deadline);
    };
    assert.equal(await observedReattachment(Date.now() + 10_000), true);
    await writeFile(
      path(),
      JSON.stringify({
        mcpServers: {
          synthetic: { command: "pi-edit", args: [], enabled: true },
        },
      }),
    );
    const restored = await settled(
      (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
    );
    assert.equal(restored?.mcpServers.synthetic.command, "synthetic-command");
  } finally {
    // eslint-disable-next-line require-atomic-updates -- restore the process-wide watch after this controlled run
    fs.watch = originalWatch;
    syncBuiltinESMExports();
  }
});

it("reconciles ownership when a watcher fails during rename", async () => {
  const originalWatch = fs.watch;
  const originalRename = fs.promises.rename;
  let failWatcher = true;
  let emitFailure: (() => void) | undefined;
  let renameSeen = false;
  const fakeWatch = (...args: unknown[]) => {
    if (args[0] === destination && failWatcher) {
      const watcher = new EventEmitter() as EventEmitter & {
        close: () => void;
      };
      watcher.close = () => {
        queueMicrotask(() => watcher.emit("close"));
      };
      emitFailure = () =>
        watcher.emit("error", new Error("synthetic watcher detail"));
      return watcher;
    }
    return (originalWatch as (...values: unknown[]) => unknown)(...args);
  };
  const fakeRename = async (...args: unknown[]) => {
    const result = await (
      originalRename as (...values: unknown[]) => Promise<unknown>
    )(...args);
    if (args[1] === path() && !renameSeen) {
      renameSeen = true;
      failWatcher = false;
      const fail = emitFailure;
      assert.notEqual(fail, undefined);
      fail!();
    }
    return result;
  };
  const restore = () => {
    fs.watch = originalWatch;
    fs.promises.rename = originalRename;
    syncBuiltinESMExports();
  };
  fs.watch = fakeWatch as typeof fs.watch;
  fs.promises.rename = fakeRename as typeof fs.promises.rename;
  syncBuiltinESMExports();
  ownershipFailureEnabled = true;
  try {
    const thing = await make("synthetic", stdio("synthetic-command"));
    const ownershipReport = await reported(
      "MCP file changed but ownership is unconfirmed",
    );
    assert.match(
      ownershipReport,
      /MCP file changed but ownership is unconfirmed/,
    );
    assert.match(reports.join("\n"), /MCP destination watcher failed/);
    assert.equal(renameSeen, true);
    assert.ok(ownershipReplaceCalls > 0);
    assert.equal(ownershipReport.includes("synthetic ownership detail"), false);
    assert.equal(ownershipReport.includes("synthetic watcher detail"), false);
    const written = await settled(
      (now) => now?.mcpServers?.synthetic?.command === "synthetic-command",
    );
    assert.equal(written?.mcpServers.synthetic.command, "synthetic-command");

    ownershipFailureEnabled = false;
    runtime.fire();
    assert.deepEqual(await settledOwnedNames(destination, ["synthetic"]), [
      "synthetic",
    ]);
    await patch(thing, { transport: stdio("new-command") });
    const recovered = await settled(
      (now) => now?.mcpServers?.synthetic?.command === "new-command",
    );
    assert.equal(recovered?.mcpServers.synthetic.command, "new-command");
    assert.deepEqual(await settledOwnedNames(destination, ["synthetic"]), [
      "synthetic",
    ]);
  } finally {
    ownershipFailureEnabled = false;
    restore();
  }
});
