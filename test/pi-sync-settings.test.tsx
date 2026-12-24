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

let page: PageStandIns | undefined;
afterEach(() => page?.close(context));

/** The form with its stand-in value and the signed-in person's ticks on the Settings thing. */
async function opened(
  node: ReactNode,
  agentDir: ReturnType<typeof standInValue<string>>,
  ticks: readonly string[] = ["read", "edit"],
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
      serve: [
        standIn(PiSyncSettingsKind, ({ self }) => ({
          agentDir: () => agentDir.watch(self),
          configure: async (change) => {
            if (change.agentDir !== undefined) {
              agentDir.set(change.agentDir);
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
      "and mcp.json (Pi-wide MCP servers).",
  );
  await waitFor(() => assert.equal(field()?.value, ""));

  await on.user.type(field()!, "  /tmp/pi-agent  ");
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
  await on.screen.findByText("Pi agent directory");
  await on.screen.findByText("/tmp/pi-agent");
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
  await on.screen.findByText("Pi agent directory");
  await on.screen.findByText("PI_CODING_AGENT_DIR or ~/.pi/agent");
  assert.equal(field(), null);
  assert.deepEqual(configures(on), []);
  assert.deepEqual(on.errors, []);
});

it("registers the Settings part for the Installation Settings plugin to discover", () => {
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
