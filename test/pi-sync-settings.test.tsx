// The directory form on page stand-ins: registration, writes on blur, live updates and read-only display.
import assert from "node:assert/strict";
import { afterEach, it } from "node:test";

import {
  BACKGROUND_CONTEXT as context,
  type KeptFrom,
} from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import {
  type PageStandIns,
  pageStandIns,
  standIn,
  standInValue,
} from "@earendil-works/pi-roam/v1/testing/page";
import { useThing } from "@earendil-works/pi-roam/v1/web";
import { ThingPages } from "@earendil-works/pi-roam/v1/web/kit";
import { PreferenceSections } from "@earendil-works/pi-roam/v1/web/preferences";
import { waitFor } from "@testing-library/dom";
import type { ReactNode } from "react";

import { checkedAgentDir } from "../agent-dir.ts";
import { PiSyncSettingsKind } from "../contract.ts";
import { PiSyncSettingsForm, SETTINGS_READ } from "../pi-sync-settings.tsx";
import { piSyncPlugin } from "../plugin.ts";
import web from "../web.tsx";

const pi = ids.workspace("pi");
const settings = ids.thing("settings", PiSyncSettingsKind);
const NO_ROUTE = {
  value: undefined,
  inner: [],
  go: () => {},
  replace: () => {},
};
const CASE = { timeout: 10_000 };

type Configure = (change: {
  agentDir?: string;
}) => Promise<{ agentDir: string }>;

type DeferredWrite = {
  value: string;
  completed: boolean;
  release: () => void;
  settled: Promise<true>;
};

const cleanupWrites: DeferredWrite[] = [];

function deferredConfigures(
  agentDir: ReturnType<typeof standInValue<string>>,
  pending: DeferredWrite[],
): Configure {
  return (change) => {
    const gate = Promise.withResolvers<true>();
    const entry: DeferredWrite = {
      value: change.agentDir!,
      completed: false,
      release: () => gate.resolve(true),
      settled: gate.promise.then(() => {
        agentDir.set(entry.value);
        entry.completed = true;
        return true;
      }),
    };
    pending.push(entry);
    cleanupWrites.push(entry);
    return entry.settled.then(() => ({ agentDir: agentDir.value }));
  };
}

async function releaseAll(pending: DeferredWrite[], index = 0): Promise<void> {
  if (index >= pending.length) {
    return undefined;
  }
  pending[index]!.release();
  await pending[index]!.settled;
  return releaseAll(pending, index + 1);
}

let page: PageStandIns | undefined;
afterEach(async () => {
  await releaseAll(cleanupWrites);
  cleanupWrites.splice(0);
  await page?.close(context);
});

/** The form with its stand-in value and the signed-in person's ticks on the Settings thing. */
async function opened(
  node: ReactNode,
  agentDir: ReturnType<typeof standInValue<string>>,
  ticks: readonly string[] = ["read", "edit"],
  configureImpl?: Configure,
): Promise<PageStandIns> {
  page = await pageStandIns(
    {
      builtIns: ["things", "transcript", "mentions", "preferences"],
      tree: {
        workspace: pi,
        kind: ids.kind("pi.things.pi"),
        name: "Pi",
        things: [
          {
            thing: settings,
            kind: PiSyncSettingsKind.name,
            name: "Pi sync",
            ticks,
          },
        ],
      },
      facets: [{ name: piSyncPlugin.name, facet: web }],
      serve: [
        standIn(PiSyncSettingsKind, ({ self }) => ({
          agentDir: () => agentDir.watch(self),
          configure: async (change) => {
            const checked =
              change.agentDir === undefined
                ? undefined
                : checkedAgentDir(change.agentDir);
            if (configureImpl !== undefined) {
              return configureImpl({ agentDir: checked });
            }
            if (checked !== undefined) {
              agentDir.set(checked);
            }
            return { agentDir: agentDir.value };
          },
        })),
      ],
    },
    context,
  );
  page.render(node);
  return page;
}

/** The Settings part, held as its host holds it. */
function Settings({ kept = null }: { readonly kept?: KeptFrom | null }) {
  const hold = useThing(PiSyncSettingsKind, pi, settings, SETTINGS_READ);
  return hold.kind === "ready" ? (
    <PiSyncSettingsForm
      held={hold.held}
      readOnly={false}
      kept={kept}
      route={NO_ROUTE}
      thing={settings}
      workspace={pi}
    />
  ) : null;
}

const field = () =>
  document.querySelector<HTMLInputElement>("input[data-agent-dir]");
const configures = (on: PageStandIns) =>
  on.log.calls
    .filter(({ method }) => method === "configure")
    .map(({ args }) => args as { agentDir?: string });

it("writes the edited directory on blur and trims its surrounding whitespace", async () => {
  const agentDir = standInValue<string>("");
  const on = await opened(<Settings />, agentDir);
  await on.screen.findByText(
    "The Pi agent directory selects where Pi sync writes both settings.json (models, filters and compaction) " +
      "and mcp.json (enabled Pi-wide MCP servers).",
  );
  await waitFor(() => assert.equal(field()?.value, ""));

  await on.user.type(field()!, "  /tmp/pi-agent  ");
  assert.deepEqual(configures(on), []);
  assert.equal(agentDir.value, "");
  await on.user.tab();
  await waitFor(() =>
    assert.deepEqual(configures(on), [{ agentDir: "/tmp/pi-agent" }]),
  );
  assert.equal(agentDir.value, "/tmp/pi-agent");
  assert.deepEqual(on.errors, []);
});

it("writes nothing on a focus and blur alone and follows an outside update", async () => {
  const agentDir = standInValue<string>("/tmp/first");
  const on = await opened(<Settings />, agentDir);
  await waitFor(() => assert.equal(field()?.value, "/tmp/first"));

  await on.user.click(field()!);
  await on.user.tab();
  assert.deepEqual(configures(on), []);
  agentDir.set("/tmp/second");
  await waitFor(() => assert.equal(field()?.value, "/tmp/second"));
  assert.deepEqual(on.errors, []);
});

it("shows a labelled value without an input when Edit is not granted", async () => {
  const on = await opened(<Settings />, standInValue<string>("/tmp/pi-agent"), [
    "read",
  ]);
  const label = await on.screen.findByText("Pi agent directory");
  const description = await on.screen.findByText(
    /Overrides PI_CODING_AGENT_DIR/,
  );
  const value = document.querySelector("[data-agent-dir]")!;
  assert.equal(value.parentElement, label.parentElement);
  assert.equal(value.parentElement, description.parentElement);
  assert.equal(field(), null);
  assert.deepEqual(configures(on), []);
  assert.deepEqual(on.errors, []);
});

it("shows a labelled value without an input when a config file keeps the thing", async () => {
  const kept: KeptFrom = {
    keeper: piSyncPlugin.name,
    layer: "pi",
    file: "pi.json",
  };
  const on = await opened(<Settings kept={kept} />, standInValue<string>(""), [
    "read",
    "edit",
  ]);
  const label = await on.screen.findByText("Pi agent directory");
  const description = await on.screen.findByText(
    /Overrides PI_CODING_AGENT_DIR/,
  );
  const value = document.querySelector("[data-agent-dir]")!;
  assert.equal(value.parentElement, label.parentElement);
  assert.equal(value.parentElement, description.parentElement);
  assert.equal(field(), null);
  assert.deepEqual(configures(on), []);
  assert.deepEqual(on.errors, []);
});

it("registers the Settings part for the Plugin Settings plugin to discover", () => {
  const contributions: [unknown, unknown][] = [];
  const self = {
    contribute: (registry: unknown, value: unknown) => {
      contributions.push([registry, value]);
    },
  } as unknown as Parameters<typeof web.setup>[1];
  web.setup({} as Parameters<typeof web.setup>[0], self);
  const pages = contributions.find(
    ([registry]) => registry === ThingPages,
  )?.[1] as readonly { kind: string; settings?: unknown }[] | undefined;
  assert.equal(pages?.length, 1);
  assert.equal(pages?.[0]?.kind, PiSyncSettingsKind.name);
  assert.equal(PiSyncSettingsKind.info.seed?.name, "Pi sync");
  assert.notEqual(pages?.[0]?.settings, undefined);
  assert.equal(
    contributions.some(([registry]) => registry === PreferenceSections),
    false,
  );
});

it(
  "uses Field label and description semantics without Save or a Fieldset",
  CASE,
  async () => {
    const on = await opened(<Settings />, standInValue<string>("/tmp/first"));
    await waitFor(() => assert.notEqual(field(), null));
    const input = field()!;
    const label = await on.screen.findByText("Pi agent directory");
    const description = await on.screen.findByText(
      /Overrides PI_CODING_AGENT_DIR/,
    );

    assert.equal(label.tagName, "LABEL");
    assert.equal(description.tagName, "P");
    assert.equal(input.getAttribute("aria-labelledby"), label.id);
    assert.equal(input.getAttribute("aria-label"), "Pi agent directory");
    assert.equal(input.getAttribute("placeholder"), "~/.pi/agent");
    assert.ok(
      input
        .getAttribute("aria-describedby")
        ?.split(" ")
        .includes(description.id),
    );
    assert.equal(on.screen.queryByRole("button", { name: /save/i }), null);
    assert.equal(document.querySelector("fieldset"), null);
    assert.deepEqual(on.errors, []);
  },
);

it("keeps a rejected draft and shows endpoint validation", CASE, async () => {
  const agentDir = standInValue<string>("/tmp/first");
  const on = await opened(<Settings />, agentDir);
  await waitFor(() => assert.equal(field()?.value, "/tmp/first"));

  await on.user.clear(field()!);
  await on.user.type(field()!, "relative/agent");
  assert.deepEqual(configures(on), []);
  assert.equal(agentDir.value, "/tmp/first");
  await on.user.tab();
  await on.screen.findByText("Use an absolute path, ~, or ~/...");
  assert.equal(field()?.value, "relative/agent");
  assert.equal(agentDir.value, "/tmp/first");
  assert.deepEqual(configures(on), [{ agentDir: "relative/agent" }]);

  await on.user.clear(field()!);
  await on.user.type(field()!, "/tmp/second");
  await on.user.tab();
  await waitFor(() => assert.equal(agentDir.value, "/tmp/second"));
  await waitFor(() =>
    assert.equal(
      on.screen.queryByText("Use an absolute path, ~, or ~/..."),
      null,
    ),
  );
  assert.equal(field()?.value, "/tmp/second");
  assert.deepEqual(on.errors, []);
});

it(
  "does not duplicate an unchanged blur while a write is pending",
  CASE,
  async () => {
    const agentDir = standInValue<string>("/tmp/first");
    const pending: DeferredWrite[] = [];
    const on = await opened(
      <Settings />,
      agentDir,
      ["read", "edit"],
      deferredConfigures(agentDir, pending),
    );
    await waitFor(() => assert.equal(field()?.value, "/tmp/first"));

    await on.user.clear(field()!);
    await on.user.type(field()!, "/tmp/second");
    await on.user.tab();
    await waitFor(() => assert.equal(pending.length, 1));
    await on.user.click(field()!);
    await on.user.tab();

    assert.equal(pending.length, 1);
    assert.deepEqual(configures(on), [{ agentDir: "/tmp/second" }]);
    assert.equal(field()?.value, "/tmp/second");
    pending[0]!.release();
    await waitFor(() => assert.equal(pending[0]!.completed, true));
    assert.equal(agentDir.value, "/tmp/second");
    assert.deepEqual(configures(on), [{ agentDir: "/tmp/second" }]);
    assert.deepEqual(on.errors, []);
  },
);

it(
  "serializes blur writes and preserves the newest draft and stored value",
  CASE,
  async () => {
    const agentDir = standInValue<string>("/tmp/first");
    const pending: DeferredWrite[] = [];
    const on = await opened(
      <Settings />,
      agentDir,
      ["read", "edit"],
      deferredConfigures(agentDir, pending),
    );
    await waitFor(() => assert.equal(field()?.value, "/tmp/first"));

    await on.user.clear(field()!);
    await on.user.type(field()!, "/tmp/older");
    await on.user.tab();
    await waitFor(() => assert.equal(pending.length, 1));
    await on.user.clear(field()!);
    await on.user.type(field()!, "/tmp/newer");
    await on.user.tab();

    assert.equal(pending.length, 1);
    assert.deepEqual(configures(on), [{ agentDir: "/tmp/older" }]);
    assert.equal(field()?.value, "/tmp/newer");
    pending[0]!.release();
    await waitFor(() => assert.equal(pending.length, 2));
    assert.equal(pending[0]!.completed, true);
    assert.deepEqual(configures(on), [
      { agentDir: "/tmp/older" },
      { agentDir: "/tmp/newer" },
    ]);
    assert.equal(agentDir.value, "/tmp/older");
    assert.equal(field()?.value, "/tmp/newer");

    pending[1]!.release();
    await waitFor(() => assert.equal(pending[1]!.completed, true));
    await waitFor(() => assert.equal(agentDir.value, "/tmp/newer"));
    assert.deepEqual(configures(on), [
      { agentDir: "/tmp/older" },
      { agentDir: "/tmp/newer" },
    ]);
    assert.equal(field()?.value, "/tmp/newer");
    assert.deepEqual(on.errors, []);
  },
);

it("preserves an ABA draft until its own write completes", CASE, async () => {
  const agentDir = standInValue<string>("/tmp/first");
  const pending: DeferredWrite[] = [];
  const on = await opened(
    <Settings />,
    agentDir,
    ["read", "edit"],
    deferredConfigures(agentDir, pending),
  );
  await waitFor(() => assert.equal(field()?.value, "/tmp/first"));

  await on.user.clear(field()!);
  await on.user.type(field()!, "/tmp/older");
  await on.user.tab();
  await waitFor(() => assert.equal(pending.length, 1));

  await on.user.clear(field()!);
  await on.user.type(field()!, "/tmp/newer");
  await on.user.tab();
  await on.user.clear(field()!);
  await on.user.type(field()!, "/tmp/older");
  await on.user.tab();

  assert.equal(pending.length, 1);
  assert.deepEqual(configures(on), [{ agentDir: "/tmp/older" }]);
  assert.equal(field()?.value, "/tmp/older");

  pending[0]!.release();
  await waitFor(() => assert.equal(pending.length, 2));
  assert.equal(pending[0]!.completed, true);
  assert.equal(field()?.value, "/tmp/older");

  pending[1]!.release();
  await waitFor(() => assert.equal(pending.length, 3));
  assert.equal(pending[1]!.completed, true);
  assert.equal(agentDir.value, "/tmp/newer");
  assert.equal(field()?.value, "/tmp/older");

  pending[2]!.release();
  await waitFor(() => assert.equal(pending[2]!.completed, true));
  await waitFor(() => assert.equal(agentDir.value, "/tmp/older"));
  assert.deepEqual(configures(on), [
    { agentDir: "/tmp/older" },
    { agentDir: "/tmp/newer" },
    { agentDir: "/tmp/older" },
  ]);

  agentDir.set("/tmp/outside");
  await waitFor(() => assert.equal(field()?.value, "/tmp/outside"));
  assert.deepEqual(on.errors, []);
});
