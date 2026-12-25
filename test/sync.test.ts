// The whole path on a real server: each change of a setting reaches Pi's file. The cases share one server, and
// each builds on the ones before.

import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os, { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { after, before, it } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { CompactionSettingsKind } from "@andornaut/pi-roam-context-autocompact/contract";
import { ModelFiltersKind } from "@andornaut/pi-roam-model-filter/contract";
import {
  BACKGROUND_CONTEXT as context,
  type Ctx,
  type IdOf,
  type KindName,
  type PiRoamPrincipal,
  type ThingId,
  ThingsList,
  withTicks,
  type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import type { ProviderId } from "@earendil-works/pi-roam/v1/providers";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { SessionDefaultsKind } from "@earendil-works/pi-roam/v1/sessions";
import {
  ids,
  owner,
  TEST_MODEL_PROVIDER,
  testModelProvider,
  type TestServer,
  testServer,
} from "@earendil-works/pi-roam/v1/testing";

import { PiSyncSettingsKind } from "../contract.ts";
import { piSyncPlugin } from "../plugin.ts";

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
let server: TestServer;
let pi: WorkspaceId;
let provider: ProviderId;

type Settings = Record<string, unknown> & {
  readonly compaction?: {
    readonly modelOverrides: Record<string, { readonly reserveTokens: number }>;
  };
};

const path = () => join(folder, "settings.json");
const settings = async (file = path()): Promise<Settings> =>
  JSON.parse(await readFile(file, "utf8"));

/** Pi's settings once `done` holds of them, else as they are after 10 seconds, long before a retry is due. */
async function settled(
  done: (now: Settings) => boolean,
  deadline = Date.now() + 10_000,
  file = path(),
): Promise<Settings> {
  const now = await settings(file).catch((): Settings => ({}));
  if (done(now) || Date.now() > deadline) {
    return now;
  }
  await delay(50);
  return settled(done, deadline, file);
}

/** Runs `change` on the one thing of `kind` in Pi, as the server. */
async function onThing(
  kind: { readonly name: KindName },
  change: (thing: ThingId, ctx: Ctx<PiRoamPrincipal>) => Promise<unknown>,
): Promise<void> {
  await server.host.root(async (ctx) => {
    const list = await ctx.get(ThingsList, {
      workspace: pi,
      kind: kind.name,
      from: "here",
    });
    const watch = await list.list.watch(ctx);
    await watch.stop();
    await change(watch.value.rows[0]!.thing, ctx);
  }, context);
}

async function restart() {
  await server.stop(context);
  // eslint-disable-next-line require-atomic-updates -- the cases run one after another
  server = await server.restart(context);
}

async function renameSettings(name: string) {
  await onThing(PiSyncSettingsKind, async (thing, ctx) => {
    const things = await ctx.get(Things, {});
    await things.rename({ thing, name }, ctx);
  });
}

async function settingsName(): Promise<string | undefined> {
  return server.host.root(async (ctx) => {
    const list = await ctx.get(ThingsList, {
      workspace: pi,
      kind: PiSyncSettingsKind.name,
      from: "here",
    });
    const watch = await list.list.watch(ctx);
    const name = watch.value.rows[0]?.name;
    await watch.stop();
    return name;
  }, context);
}

before(async () => {
  folder = await mkdtemp(join(tmpdir(), "pi-sync-"));
  await writeFile(path(), '{"theme":"dark"}');
  process.env.PI_CODING_AGENT_DIR = folder;
  const plugins = [
    ...(await staged(join(folder, "stage"))),
    TEST_MODEL_PROVIDER,
  ];
  server = await testServer({ plugins }, context);
  pi = await server.host.root(
    async (ctx) => (await ctx.get(Things, {})).pi({}, ctx),
    context,
  );
});

after(async () => {
  delete process.env.PI_CODING_AGENT_DIR;
  await server?.close(context);
  await rm(folder, { force: true, recursive: true });
});

it("writes the limits of a new provider's models under the provider id Pi uses, and keeps other settings", async () => {
  const by = await owner(server, context);
  provider = await testModelProvider(server, { workspace: pi, by }, context);
  const now = await settled(({ compaction }) => compaction !== undefined);
  assert.equal(now.theme, "dark");
  assert.deepEqual(Object.keys(now.compaction?.modelOverrides ?? {}), [
    "faux/faux-1",
    "faux/faux-thinking",
  ]);
  // The seeded allowlist names no faux model, and an empty list is not written.
  assert.equal(now.enabledModels, undefined);
});

it("follows the model filters", async () => {
  await onThing(ModelFiltersKind, async (thing, ctx) => {
    const ref = await ctx.get(ModelFiltersKind.contract, {
      workspace: pi,
      thing: thing as IdOf<typeof ModelFiltersKind>,
    });
    await withTicks(ref, "edit")!.configure(
      { filters: [{ kind: "exclude", enabled: true, pattern: "thinking" }] },
      ctx,
    );
  });
  const now = await settled(({ enabledModels }) => enabledModels !== undefined);
  assert.deepEqual(now.enabledModels, ["faux/faux-1"]);
});

it("follows the compaction thresholds", async () => {
  await onThing(CompactionSettingsKind, async (thing, ctx) => {
    const ref = await ctx.get(CompactionSettingsKind.contract, {
      workspace: pi,
      thing: thing as IdOf<typeof CompactionSettingsKind>,
    });
    await withTicks(ref, "edit")!.configure({ backgroundKiB: 50 }, ctx);
  });
  const reserve = (now: Settings) =>
    now.compaction?.modelOverrides["faux/faux-1"]?.reserveTokens;
  const expected = 128_000 - 50 * 1024;
  assert.equal(
    reserve(await settled((now) => reserve(now) === expected)),
    expected,
  );
});

it("follows the session defaults", async () => {
  await onThing(SessionDefaultsKind, async (thing, ctx) => {
    const ref = await ctx.get(SessionDefaultsKind.contract, {
      workspace: pi,
      thing: thing as IdOf<typeof SessionDefaultsKind>,
    });
    await withTicks(ref, "edit")!.setFields(
      { model: { provider, model: ids.model("faux-1"), thinking: "off" } },
      ctx,
    );
  });
  const now = await settled(({ defaultModel }) => defaultModel !== undefined);
  assert.equal(now.defaultProvider, "faux");
  assert.equal(now.defaultModel, "faux-1");
  assert.equal(now.defaultThinkingLevel, "off");
});

it("puts back a synced setting that Pi changed, and keeps the others", async () => {
  await writeFile(
    path(),
    JSON.stringify({ ...(await settings()), defaultModel: "own", theme: "x" }),
  );
  const now = await settled(({ defaultModel }) => defaultModel === "faux-1");
  assert.equal(now.defaultModel, "faux-1");
  assert.equal(now.theme, "x");
});

it("syncs at its start", async () => {
  await server.stop(context);
  await writeFile(path(), '{"defaultModel":"own"}');
  // eslint-disable-next-line require-atomic-updates -- the cases run one after another
  server = await server.restart(context);
  const now = await settled(({ defaultModel }) => defaultModel === "faux-1");
  assert.equal(now.defaultModel, "faux-1");
  assert.deepEqual(now.enabledModels, ["faux/faux-1"]);
});

it("follows the configured Pi agent directory and watches its file", async () => {
  const otherFolder = join(folder, "other");
  const otherPath = join(otherFolder, "settings.json");
  await mkdir(otherFolder);
  await writeFile(otherPath, '{"theme":"light"}');
  await onThing(PiSyncSettingsKind, async (thing, ctx) => {
    const ref = await ctx.get(PiSyncSettingsKind.contract, {
      workspace: pi,
      thing: thing as IdOf<typeof PiSyncSettingsKind>,
    });
    await withTicks(ref, "edit")!.configure({ agentDir: otherFolder }, ctx);
  });
  const now = await settled(
    ({ defaultModel }) => defaultModel === "faux-1",
    Date.now() + 10_000,
    otherPath,
  );
  assert.equal(now.defaultModel, "faux-1");
  assert.equal(now.theme, "light");

  await writeFile(otherPath, JSON.stringify({ ...now, defaultModel: "own" }));
  const corrected = await settled(
    ({ defaultModel }) => defaultModel === "faux-1",
    Date.now() + 10_000,
    otherPath,
  );
  assert.equal(corrected.defaultModel, "faux-1");

  await writeFile(
    path(),
    JSON.stringify({ ...(await settings()), defaultModel: "own" }),
  );
  await onThing(PiSyncSettingsKind, async (thing, ctx) => {
    const ref = await ctx.get(PiSyncSettingsKind.contract, {
      workspace: pi,
      thing: thing as IdOf<typeof PiSyncSettingsKind>,
    });
    await withTicks(ref, "edit")!.configure({ agentDir: "" }, ctx);
  });
  const restored = await settled(
    ({ defaultModel }) => defaultModel === "faux-1",
  );
  assert.equal(restored.defaultModel, "faux-1");
});

it("refuses a relative Pi agent directory and keeps the stored one", async () => {
  const refused = { code: "andornaut.pi-sync.relative-agent-dir" };
  await onThing(PiSyncSettingsKind, async (thing, ctx) => {
    const ref = await ctx.get(PiSyncSettingsKind.contract, {
      workspace: pi,
      thing: thing as IdOf<typeof PiSyncSettingsKind>,
    });
    const edit = withTicks(ref, "edit")!;
    assert.deepEqual(await edit.configure({ agentDir: " ~/agent " }, ctx), {
      agentDir: "~/agent",
    });
    await assert.rejects(
      edit.configure({ agentDir: "relative/agent" }, ctx),
      refused,
    );
    assert.deepEqual(await edit.configure({}, ctx), { agentDir: "~/agent" });
    await edit.configure({ agentDir: "" }, ctx);
  });
  await server.host.root(async (ctx) => {
    await assert.rejects(
      makeThing(
        await ctx.get(Things, {}),
        PiSyncSettingsKind,
        {
          workspace: pi,
          name: "Relative",
          input: { agentDir: "./agent" },
          by: { kind: "plugin", plugin: piSyncPlugin.name },
        },
        ctx,
      ),
      refused,
    );
  }, context);
});

it("renames only the original Settings label at startup", async () => {
  await renameSettings("Pi sync settings");
  await restart();
  await writeFile(path(), '{"defaultModel":"own"}');
  await settled(({ defaultModel }) => defaultModel === "faux-1");
  assert.equal(await settingsName(), "Pi sync");

  await renameSettings("Custom name");
  await restart();
  await writeFile(path(), '{"defaultModel":"own"}');
  await settled(({ defaultModel }) => defaultModel === "faux-1");
  assert.equal(await settingsName(), "Custom name");
});

it("reports no failure", () => {
  assert.deepEqual(server.errors, []);
});

it("reports a settings watcher setup failure and recovers on restart", async () => {
  const watched = join(folder, "watched");
  const watchedPath = join(watched, "settings.json");
  await mkdir(watched);
  await writeFile(watchedPath, '{"defaultModel":"own"}');
  await onThing(PiSyncSettingsKind, async (thing, ctx) => {
    const ref = await ctx.get(PiSyncSettingsKind.contract, {
      workspace: pi,
      thing: thing as IdOf<typeof PiSyncSettingsKind>,
    });
    await withTicks(ref, "edit")!.configure({ agentDir: watched }, ctx);
  });
  const initial = await settled(
    ({ defaultModel }) => defaultModel === "faux-1",
    Date.now() + 10_000,
    watchedPath,
  );
  assert.equal(initial.defaultModel, "faux-1");

  const previousConsoleError = console.error;
  const reports: string[] = [];
  const restore = () => {
    console.error = previousConsoleError;
  };
  console.error = (...args: unknown[]) => {
    reports.push(args.map(String).join(" "));
  };
  try {
    await server.stop(context);
    await rm(watched, { recursive: true, force: true });
    // eslint-disable-next-line require-atomic-updates -- the cases run one after another
    server = await server.restart(context);
    const reported = async (deadline: number): Promise<string> => {
      const report = reports.join("\n");
      if (
        report.includes("Pi's settings watcher failed") ||
        Date.now() > deadline
      ) {
        return report;
      }
      await delay(50);
      return reported(deadline);
    };
    const report = await reported(Date.now() + 10_000);
    assert.match(report, /Pi's settings watcher failed/);
    assert.match(report, /settings watcher failed/);
    assert.equal(report.includes(watched), false);
    await assert.rejects(readFile(watchedPath, "utf8"), { code: "ENOENT" });

    await mkdir(watched);
    await writeFile(watchedPath, '{"defaultModel":"own"}');
    await restart();
    const recovered = await settled(
      ({ defaultModel }) => defaultModel === "faux-1",
      Date.now() + 10_000,
      watchedPath,
    );
    assert.equal(recovered.defaultModel, "faux-1");
    assert.equal(
      reports.filter((line) => line.includes("Pi's settings watcher failed"))
        .length,
      1,
    );
  } finally {
    restore();
  }
});
